// Taking pictures of designs. One look at the page is cut into pieces, and each piece is written as
// two JPEG copies and a tiny one, and as a 2x PNG too if one was asked for, on all performance cores at once.
#import "canvas.h"
#import <Accelerate/Accelerate.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdatomic.h>
#include <sys/mman.h>
#include <sys/sysctl.h>

// The copies: the page's own size, half and an eighth of it, each made from the last. The first is
// made from the 2x picture, or is the picture itself when the page was painted at 1x.
static NSString *const kCopies[] = {@"l", @"m", nil};
static const vImagePixelCount kShrink[] = {2, 2, 4};
static const double kJpegQuality = 0.85;
// One step below what draws the canvas, so that pictures never cost it a frame.
static const qos_class_t kUrgency = QOS_CLASS_USER_INITIATED;
static const CGBitmapInfo kPixels = (CGBitmapInfo)kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little;
static const CGBitmapInfo kSolid = (CGBitmapInfo)kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little;

NSString *js_string(NSString *s) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:@[ s ] options:0 error:nil];
    NSString *list = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    return [list substringWithRange:NSMakeRange(1, list.length - 2)];
}

static bool allowed(NSString *path) {
    if (![path isKindOfClass:NSString.class] || ![path.pathExtension isEqualToString:@"png"]) return false;
    return [path.stringByStandardizingPath hasPrefix:[g_state stringByAppendingString:@"/shots/"]];
}

@interface EaselPiece : NSObject
@property (nonatomic) CGFloat y, height;  // In points, from the top of the picture.
@property (nonatomic, copy) NSString *path;
@property (nonatomic) BOOL small;  // Leaves the PNG out, which takes four times as long as the copies together.
@end

@implementation EaselPiece
@end

// ---- writing

static CGColorSpaceRef srgb(void) {
    static CGColorSpaceRef space;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB); });
    return space;
}

// Writes beside `path` and renames, so nobody reads half a picture.
static NSString *write_image(const vImage_Buffer *px, bool solid, NSString *path, UTType *type) {
    CGDataProviderRef bytes = CGDataProviderCreateWithData(NULL, px->data, px->rowBytes * px->height, NULL);
    CGImageRef image = CGImageCreate(px->width, px->height, 8, 32, px->rowBytes, srgb(), solid ? kSolid : kPixels, bytes, NULL, false, kCGRenderingIntentDefault);
    CGDataProviderRelease(bytes);
    NSString *part = [path stringByAppendingFormat:@".%d.part", getpid()];
    CGImageDestinationRef out = CGImageDestinationCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:part], (__bridge CFStringRef)type.identifier, 1, NULL);
    // Trying every PNG filter takes four times as long and saves nothing on flat interface colours.
    NSDictionary *how = @{
        (id)kCGImageDestinationLossyCompressionQuality : @(kJpegQuality),
        (id)kCGImagePropertyPNGDictionary : @{(id)kCGImagePropertyPNGCompressionFilter : @(IMAGEIO_PNG_FILTER_NONE)},
    };
    if (out && image) CGImageDestinationAddImage(out, image, (__bridge CFDictionaryRef)how);
    bool ok = out && image && CGImageDestinationFinalize(out);
    if (out) CFRelease(out);
    CGImageRelease(image);
    if (ok && rename(part.fileSystemRepresentation, path.fileSystemRepresentation) == 0) return nil;
    unlink(part.fileSystemRepresentation);
    return [@"could not write " stringByAppendingString:path];
}

// Writes the smallest copy as plain pixels: width, height, then red, green, blue and a full fourth for each.
// The canvas shows thousands of these at once. Unpacking as many JPEGs takes seconds, in the very process that has the screen to draw.
static NSString *write_pixels(const vImage_Buffer *px, NSString *path) {
    NSMutableData *all = [NSMutableData dataWithLength:8 + px->width * px->height * 4];
    uint32_t size[2] = {(uint32_t)px->width, (uint32_t)px->height};
    memcpy(all.mutableBytes, size, sizeof size);
    vImage_Buffer to = {.data = (uint8_t *)all.mutableBytes + 8, .width = px->width, .height = px->height, .rowBytes = px->width * 4};
    const uint8_t order[4] = {2, 1, 0, 3}, full[4] = {0, 0, 0, 255};
    // The last bit of the mask takes the fourth channel from `full`.
    if (vImagePermuteChannelsWithMaskedInsert_ARGB8888(px, &to, order, 1, full, kvImageNoFlags) != kvImageNoError) return @"could not order the picture's colours";
    return [all writeToFile:path atomically:YES] ? nil : [@"could not write " stringByAppendingString:path];
}

// Whether nothing shows through. A PNG without the fourth channel is written in two thirds of the time.
static bool is_solid(const vImage_Buffer *px) {
    for (size_t y = 0; y < px->height; y++) {
        const uint32_t *row = (const uint32_t *)((const uint8_t *)px->data + y * px->rowBytes);
        uint32_t all = 0xFF000000u;
        for (size_t x = 0; x < px->width; x++) all &= row[x];
        if (all != 0xFF000000u) return false;
    }
    return true;
}

// Room for the three copies of a piece and for vImage to work in. It comes straight from the system
// and goes straight back: what `malloc` is given of this size it keeps for itself, a hundred megabytes in all.
typedef struct { uint8_t *at; size_t size; } Room;

static size_t size_of_copies(size_t w, size_t h) {
    size_t all = 0;
    for (int i = 0; i < 3; i++) {
        w = MAX(1u, w / kShrink[i]);
        h = MAX(1u, h / kShrink[i]);
        all += w * h * 4;
    }
    return all;
}

// The most that any step of the way down can need.
static size_t size_of_work(size_t w, size_t h) {
    ssize_t most = 0;
    for (size_t step = 1; step <= 4; step *= 2) {
        vImage_Buffer from = {.width = MAX(1u, w / step), .height = MAX(1u, h / step)};
        from.rowBytes = from.width * 4;
        for (size_t by = 2; by <= 4; by *= 2) {
            vImage_Buffer to = {.width = MAX(1u, from.width / by), .height = MAX(1u, from.height / by)};
            to.rowBytes = to.width * 4;
            most = MAX(most, vImageScale_ARGB8888(&from, &to, NULL, kvImageDoNotTile | kvImageGetTempBufferSize));
        }
    }
    return (size_t)most;
}

// Writes one piece. The full picture goes last: once it is there, all are.
static NSString *write_piece(const vImage_Buffer *full, bool twice, NSString *path, bool small, Room room) {
    NSString *stem = path.stringByDeletingPathExtension, *wrong = nil;
    vImage_Buffer from = *full;
    uint8_t *work = room.at + size_of_copies(full->width, full->height), *next = room.at;
    if (!twice) wrong = write_image(full, true, [stem stringByAppendingFormat:@".%@.jpg", kCopies[0]], UTTypeJPEG);
    for (int i = twice ? 0 : 1; i < 3 && !wrong; i++) {
        vImage_Buffer to = {.data = next, .width = MAX(1u, from.width / kShrink[i]), .height = MAX(1u, from.height / kShrink[i])};
        to.rowBytes = to.width * 4;
        next += to.rowBytes * to.height;
        vImage_Error failed = vImageScale_ARGB8888(&from, &to, work, kvImageDoNotTile);
        from = to;
        wrong = failed ? @"could not shrink the picture" : i == 2 ? write_pixels(&to, [stem stringByAppendingString:@".s.rgba"]) : write_image(&to, true, [stem stringByAppendingFormat:@".%@.jpg", kCopies[i]], UTTypeJPEG);
    }
    if (wrong || small || !twice) return wrong;
    return write_image(full, is_solid(full), path, UTTypePNG);
}

static size_t fast_cores(void) {
    static int n;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        size_t size = sizeof n;
        if (sysctlbyname("hw.perflevel0.physicalcpu", &n, &size, NULL, 0) != 0 || n < 1) n = 4;
    });
    return (size_t)n;
}

// Cuts `image` into the pieces and writes them all. Answers the first thing that went wrong.
static NSString *write_pieces(CGImageRef image, CGFloat scale, NSArray<EaselPiece *> *pieces) {
    size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image), row = w * 4;
    // Straight from the system and back to it: `malloc` keeps blocks this size for itself once freed.
    uint8_t *px = mmap(NULL, row * h, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0);
    if (px == MAP_FAILED) return @"there is no memory for the picture";
    CGContextRef c = CGBitmapContextCreate(px, w, h, 8, row, srgb(), kPixels);
    if (!c) {
        munmap(px, row * h);
        return @"the picture is too large";
    }
    // The page's own pixels live in the graphics memory; one copy brings them all here.
    CGContextSetBlendMode(c, kCGBlendModeCopy);
    CGContextDrawImage(c, CGRectMake(0, 0, w, h), image);
    CGContextRelease(c);

    NSMutableSet *folders = [NSMutableSet new];
    for (EaselPiece *p in pieces) [folders addObject:p.path.stringByDeletingLastPathComponent];
    for (NSString *dir in folders) [NSFileManager.defaultManager createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];

    size_t tallest = 1;
    for (EaselPiece *p in pieces) tallest = MAX(tallest, MIN(h, (size_t)lround(p.height * scale)));
    NSMutableArray<NSString *> *wrongs = [NSMutableArray new];
    __block atomic_size_t next = 0;
    dispatch_apply(MIN(fast_cores(), pieces.count), dispatch_get_global_queue(kUrgency, 0), ^(size_t worker) {
        // The work a scale needs grows with its size, so what the tallest piece needs does for all.
        Room room = {.size = size_of_copies(w, tallest) + size_of_work(w, tallest)};
        room.at = mmap(NULL, room.size, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0);
        if (room.at == MAP_FAILED) {
            @synchronized(wrongs) { [wrongs addObject:@"there is no memory for the pictures"]; }
            return;
        }
        for (size_t i; (i = atomic_fetch_add(&next, 1)) < pieces.count;) @autoreleasepool {
            size_t top = MIN(h - 1, (size_t)lround(pieces[i].y * scale)), rows = MAX(1u, MIN(h - top, (size_t)lround(pieces[i].height * scale)));
            vImage_Buffer piece = {.data = px + top * row, .width = w, .height = MIN(rows, tallest), .rowBytes = row};
            NSString *wrong = write_piece(&piece, scale > 1.5, pieces[i].path, pieces[i].small, room);
            if (wrong) @synchronized(wrongs) { [wrongs addObject:wrong]; }
        }
        munmap(room.at, room.size);
    });
    munmap(px, row * h);
    return wrongs.firstObject;
}

// ---- answering the page

// The page also hears how many megabytes it holds, to start over before it is too many.
static void answer(WKWebView *view, NSString *job, NSString *error) {
    NSString *js = [NSString stringWithFormat:@"window.easelSnapped(%@, %@, %.0f)", js_string(job), error ? js_string(error) : @"null", megabytes_of(view)];
    [view evaluateJavaScript:js completionHandler:nil];
}

static void take(WKWebView *view, NSString *job, CGRect rect, NSArray<EaselPiece *> *pieces) {
    if (rect.size.width < 1 || rect.size.height < 1 || !pieces.count) return answer(view, job, @"the picture has no size");
    for (EaselPiece *p in pieces) if (!allowed(p.path)) return answer(view, job, @"pictures can only be written under the shots folder");
    WKSnapshotConfiguration *conf = [WKSnapshotConfiguration new];
    conf.rect = rect;
    conf.afterScreenUpdates = YES;
    [view takeSnapshotWithConfiguration:conf completionHandler:^(NSImage *shot, NSError *error) {
        CGImageRef image = [shot CGImageForProposedRect:NULL context:nil hints:nil];
        if (!image) return answer(view, job, error.localizedDescription ?: @"the page gave no picture");
        CGImageRetain(image);
        dispatch_async(dispatch_get_global_queue(kUrgency, 0), ^{
            NSString *wrong;
            @autoreleasepool { wrong = write_pieces(image, CGImageGetWidth(image) / rect.size.width, pieces); }
            CGImageRelease(image);
            dispatch_async(dispatch_get_main_queue(), ^{
                answer(view, job, wrong);
            });
        });
    }];
}

void snaps(WKWebView *view, NSDictionary *m) {
    bool small = [m[@"png"] isEqual:@NO];
    NSMutableArray *pieces = [NSMutableArray new];
    for (NSDictionary *one in [m[@"pieces"] isKindOfClass:NSArray.class] ? m[@"pieces"] : @[]) {
        EaselPiece *p = [EaselPiece new];
        p.y = [one[@"y"] doubleValue];
        p.height = [one[@"height"] doubleValue];
        p.path = [one[@"path"] isKindOfClass:NSString.class] ? one[@"path"] : @"";
        p.small = small;
        [pieces addObject:p];
    }
    NSString *job = [m[@"job"] isKindOfClass:NSString.class] ? m[@"job"] : @"";
    take(view, job, CGRectMake(0, 0, [m[@"width"] doubleValue], [m[@"height"] doubleValue]), pieces);
}

void cover(WKWebView *view, NSDictionary *m) {
    NSString *job = m[@"job"], *path = m[@"path"];
    if (!allowed(path)) return answer(view, job, @"pictures can only be written under the shots folder");
    NSDictionary *told = m[@"scene"], *at = m[@"camera"];
    CGSize size = {[m[@"width"] doubleValue], [m[@"height"] doubleValue]};
    Camera camera = {[at[@"x"] doubleValue], [at[@"y"] doubleValue], [at[@"zoom"] doubleValue]};
    dispatch_async(dispatch_get_global_queue(kUrgency, 0), ^{
        NSString *wrong;
        @autoreleasepool {
            EaselPictures *pictures = [[EaselPictures alloc] initWithFolder:[g_state stringByAppendingFormat:@"/shots/%@", told[@"project"]] changed:^{}];
            EaselScene *scene = [[EaselScene alloc] initWith:told pictures:pictures];
            // A little lighter than the window it is shown in, or a card would be an outline around nothing.
            CGImageRef image = copy_scene_image(scene, pictures, camera, size, 2, [NSColor colorWithSRGBRed:0.161 green:0.161 blue:0.176 alpha:1]);
            EaselPiece *all = [EaselPiece new];
            all.height = size.height;
            all.path = path;
            wrong = image ? write_pieces(image, 2, @[ all ]) : @"the canvas could not be drawn";
            CGImageRelease(image);
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            answer(view, job, wrong);
            post(@"files");
        });
    });
}
