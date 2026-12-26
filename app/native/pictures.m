// Taking pictures of designs: PNG at 2x, and small copies beside it.
#import "easel.h"
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

// The copies of a 2x picture: the page's own size, half and an eighth of it, each made from the last.
static NSString *const kCopies[] = {@"l", @"m", @"s"};
static const double kShares[] = {0.5, 0.5, 0.25};
static const double kJpegQuality = 0.85;

NSString *js_string(NSString *s) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:@[ s ] options:0 error:nil];
    NSString *list = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    return [list substringWithRange:NSMakeRange(1, list.length - 2)];
}

static bool allowed(NSString *path) {
    if (![path isKindOfClass:NSString.class] || ![path.pathExtension isEqualToString:@"png"]) return false;
    return [path.stringByStandardizingPath hasPrefix:[g_state stringByAppendingString:@"/shots/"]];
}

// Writes beside `path` and renames, so nobody reads half a picture.
static NSString *write_image(CGImageRef image, NSString *path, UTType *type) {
    NSString *part = [path stringByAppendingFormat:@".%d.part", getpid()];
    CGImageDestinationRef out = CGImageDestinationCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:part],
                                                                (__bridge CFStringRef)type.identifier, 1, NULL);
    if (!out) return @"could not open the picture file";
    CGImageDestinationAddImage(out, image, (__bridge CFDictionaryRef)@{(id)kCGImageDestinationLossyCompressionQuality : @(kJpegQuality)});
    bool ok = CGImageDestinationFinalize(out);
    CFRelease(out);
    if (!ok || rename(part.fileSystemRepresentation, path.fileSystemRepresentation) != 0) {
        unlink(part.fileSystemRepresentation);
        return @"could not write the picture file";
    }
    return nil;
}

// `image` at `share` of its size.
static CGImageRef smaller(CGImageRef image, double share) CF_RETURNS_RETAINED {
    size_t w = (size_t)MAX(1, lround(CGImageGetWidth(image) * share)), h = (size_t)MAX(1, lround(CGImageGetHeight(image) * share));
    CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(NULL, w, h, 8, 0, srgb, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(srgb);
    if (!c) return NULL;
    CGContextSetInterpolationQuality(c, kCGInterpolationHigh);
    CGContextSetRGBFillColor(c, 1, 1, 1, 1);
    CGContextFillRect(c, CGRectMake(0, 0, w, h));
    CGContextDrawImage(c, CGRectMake(0, 0, w, h), image);
    CGImageRef out = CGBitmapContextCreateImage(c);
    CGContextRelease(c);
    return out;
}

// The full picture and its smaller copies. The full one goes last: once it is there, all are.
static NSString *write_shot(CGImageRef image, NSString *path) {
    [NSFileManager.defaultManager createDirectoryAtPath:path.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:nil error:nil];
    NSString *stem = path.stringByDeletingPathExtension;
    CGImageRef last = CGImageRetain(image);
    NSString *wrong = nil;
    for (int i = 0; i < 3 && !wrong; i++) {
        CGImageRef next = smaller(last, kShares[i]);
        CGImageRelease(last);
        last = next;
        wrong = next ? write_image(next, [stem stringByAppendingFormat:@".%@.jpg", kCopies[i]], UTTypeJPEG) : @"could not shrink the picture";
    }
    CGImageRelease(last);
    return wrong ?: write_image(image, path, UTTypePNG);
}

static void answer_snap(WKWebView *view, NSString *job, NSString *error) {
    NSString *js = [NSString stringWithFormat:@"window.easelSnapped(%@, %@)", js_string(job), error ? js_string(error) : @"null"];
    [view evaluateJavaScript:js completionHandler:nil];
}

void snap(WKWebView *view, NSDictionary *m) {
    NSString *job = [m[@"job"] isKindOfClass:NSString.class] ? m[@"job"] : @"";
    NSString *path = m[@"path"];
    CGRect rect = CGRectMake([m[@"x"] doubleValue], [m[@"y"] doubleValue], [m[@"width"] doubleValue], [m[@"height"] doubleValue]);
    if (!allowed(path)) return answer_snap(view, job, @"pictures can only be written under the shots folder");
    if (rect.size.width < 1 || rect.size.height < 1) return answer_snap(view, job, @"the picture has no size");
    WKSnapshotConfiguration *conf = [WKSnapshotConfiguration new];
    conf.rect = rect;
    conf.afterScreenUpdates = YES;
    [view takeSnapshotWithConfiguration:conf completionHandler:^(NSImage *image, NSError *error) {
        CGImageRef cg = [image CGImageForProposedRect:NULL context:nil hints:nil];
        if (!cg) return answer_snap(view, job, error.localizedDescription ?: @"the page gave no picture");
        CGImageRetain(cg);
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            NSString *wrong;
            @autoreleasepool { wrong = write_shot(cg, path); }
            CGImageRelease(cg);
            dispatch_async(dispatch_get_main_queue(), ^{
                answer_snap(view, job, wrong);
                if ([path.lastPathComponent isEqualToString:@"cover.png"]) post(@"files");
            });
        });
    }];
}

