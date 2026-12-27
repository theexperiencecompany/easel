// Pictures on the graphics chip. The smallest size of all of them is always there, which is little.
// Sharper ones are loaded for what is on screen, and go when they are out of sight.
#import "canvas.h"
#import <ImageIO/ImageIO.h>
#include <fcntl.h>
#include <malloc/malloc.h>

static const struct { NSString *suffix; double scale; int by; } kSizes[kLevels] = {{@".s.rgba", 0.125, 1}, {@".m.jpg", 0.25, 2}, {@".m.jpg", 0.5, 1}, {@".l.jpg", 1, 1}, {@".png", 2, 1}};
static const double kStretch = 1.25;  // A picture may be drawn this much bigger than it is before a sharper one is worth loading.
static const uint32_t kSide = 2048;
static const uint32_t kGutter = 2;    // Empty pixels around each, or scaling one would mix in its neighbour.
static const size_t kMovingAtOnce = 2, kAtOnce = 6;

os_unfair_lock g_pictures = OS_UNFAIR_LOCK_INIT;

id<MTLDevice> chip(void) {
    static id<MTLDevice> device;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ device = MTLCreateSystemDefaultDevice(); });
    return device;
}

id<MTLCommandQueue> chip_queue(void) {
    static id<MTLCommandQueue> queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ queue = [chip() newCommandQueue]; });
    return queue;
}

int level_for(double needed) {
    for (int i = 0; i < kLevels; i++) if (needed <= kSizes[i].scale * kStretch) return i;
    return kLevels - 1;
}

@implementation EaselSheet
@end
@implementation EaselPicture
@end

// A texture with room for smaller copies of itself, which `shrink` fills in.
static id<MTLTexture> texture_of(uint32_t w, uint32_t h, bool smaller) {
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:w height:h mipmapped:smaller];
    // Further down neighbours on a sheet would run into each other.
    if (smaller) d.mipmapLevelCount = MIN(d.mipmapLevelCount, 4u);
    return [chip() newTextureWithDescriptor:d];
}

static void shrink(id<MTLTexture> texture) {
    id<MTLCommandBuffer> c = [chip_queue() commandBuffer];
    id<MTLBlitCommandEncoder> e = [c blitCommandEncoder];
    [e generateMipmapsForTexture:texture];
    [e endEncoding];
    [c commit];
    [c waitUntilCompleted];
}

@implementation EaselPictures {
    NSString *_folder;
    dispatch_block_t _changed;
    NSMutableDictionary<NSString *, EaselPicture *> *_all;
    NSMutableArray<EaselSheet *> *_sheets;
    dispatch_queue_t _small, _sharp;
    _Atomic size_t _loading;
}

- (instancetype)initWithFolder:(NSString *)folder changed:(dispatch_block_t)changed {
    self = [super init];
    _folder = [folder copy];
    _changed = [changed copy];
    _all = [NSMutableDictionary new];
    _sheets = [NSMutableArray new];
    _small = dispatch_queue_create("easel.small", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
    _sharp = dispatch_queue_create("easel.sharp", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_CONCURRENT, QOS_CLASS_USER_INITIATED, 0));
    return self;
}

- (EaselPicture *)named:(NSString *)name {
    EaselPicture *p = _all[name];
    if (!p) _all[name] = p = [EaselPicture new];
    return p;
}

- (NSArray<EaselSheet *> *)sheets { return _sheets; }
- (void)waitForSmall { dispatch_sync(_small, ^{}); }

- (void)loadSmall:(NSArray<NSString *> *)names versions:(const double *)versions {
    NSMutableArray<NSString *> *missing = [NSMutableArray new];
    NSMutableArray<EaselPicture *> *into = [NSMutableArray new];
    NSMutableData *which = [NSMutableData new];
    os_unfair_lock_lock(&g_pictures);
    for (NSUInteger i = 0; i < names.count; i++) {
        EaselPicture *p = [self named:names[i]];
        if (versions[i] == 0 || p->asked[0] == versions[i]) continue;
        p->asked[0] = versions[i];
        [missing addObject:names[i]];
        [into addObject:p];
        [which appendBytes:&versions[i] length:sizeof(double)];
    }
    os_unfair_lock_unlock(&g_pictures);
    if (missing.count) dispatch_async(_small, ^{ [self pack:missing into:into versions:which.bytes keeping:which]; });
}

- (NSString *)smallOf:(NSString *)name { return [_folder stringByAppendingFormat:@"/%@%@", name, kSizes[0].suffix]; }

// Copies plain pixels onto sheets, and hands over each sheet when it is full.
- (void)pack:(NSArray<NSString *> *)names into:(NSArray<EaselPicture *> *)into versions:(const double *)versions keeping:(NSData *)data {
    // The tallest first, so those side by side are alike. In any other order two thirds of the sheets would be empty.
    typedef struct { uint32_t name, high; } Next;
    NSMutableData *order = [NSMutableData dataWithLength:names.count * sizeof(Next)];
    Next *next = order.mutableBytes;
    for (uint32_t i = 0; i < names.count; i++) {
        uint32_t size[2] = {0};
        int fd = open([self smallOf:names[i]].fileSystemRepresentation, O_RDONLY);
        if (fd >= 0) { (void)pread(fd, size, sizeof size, 0); close(fd); }
        next[i] = (Next){i, size[1]};
    }
    qsort_b(next, names.count, sizeof *next, ^int(const void *a, const void *b) { return (((Next *)a)->high < ((Next *)b)->high) - (((Next *)a)->high > ((Next *)b)->high); });
    NSUInteger at = 0;
    while (at < names.count) @autoreleasepool {
        uint32_t *px = calloc((size_t)kSide * kSide, 4);
        struct { NSUInteger index; uint32_t x, y, w, h; } spots[4096];
        size_t n = 0;
        uint32_t x = 1, y = 1, row = 0;
        for (; at < names.count && n < 4096; at++) {
            NSData *file = [NSData dataWithContentsOfFile:[self smallOf:names[next[at].name]]];
            const uint32_t *in = file.bytes;
            if (file.length < 12 || file.length < 8 + (size_t)in[0] * in[1] * 4) continue;
            uint32_t w = MIN(in[0], kSide - kGutter), h = MIN(in[1], kSide - kGutter);
            if (x + w + 1 > kSide) { x = 1; y += row; row = 0; }
            if (y + h + 1 > kSide) break;
            // One pixel more on each side has the picture's own edge colours, for when it is scaled.
            for (int64_t r = -1; r <= h; r++) {
                const uint32_t *from = in + 2 + (size_t)MIN(MAX(r, 0), h - 1) * in[0];
                uint32_t *to = px + (size_t)(y + r) * kSide + x;
                memcpy(to, from, w * 4);
                to[-1] = from[0];
                to[w] = from[w - 1];
            }
            spots[n].index = next[at].name; spots[n].x = x; spots[n].y = y; spots[n].w = w; spots[n].h = h;
            n++;
            x += w + kGutter;
            row = MAX(row, h + kGutter);
        }
        if (!n) { free(px); break; }
        uint32_t high = MIN(kSide, y + row);
        EaselSheet *sheet = [EaselSheet new];
        sheet->texture = texture_of(kSide, high, true);
        sheet->bytes = (size_t)kSide * high * 4;
        [sheet->texture replaceRegion:MTLRegionMake2D(0, 0, kSide, high) mipmapLevel:0 withBytes:px bytesPerRow:kSide * 4];
        free(px);
        shrink(sheet->texture);
        os_unfair_lock_lock(&g_pictures);
        [_sheets addObject:sheet];
        for (size_t i = 0; i < n; i++) {
            float w = kSide, h = high;
            into[spots[i].index]->pieces[0] = (Piece){sheet, spots[i].x / w, spots[i].y / h, (spots[i].x + spots[i].w) / w, (spots[i].y + spots[i].h) / h, (float)spots[i].h / spots[i].w, versions[spots[i].index]};
        }
        [self dropUnused];
        os_unfair_lock_unlock(&g_pictures);
        _changed();
    }
    // Reading thousands of files leaves tens of megabytes that nobody uses and malloc keeps.
    malloc_zone_pressure_relief(NULL, 0);
}

// A sheet of small pictures goes once each of them has a newer one elsewhere.
- (void)dropUnused {
    NSHashTable *used = [NSHashTable hashTableWithOptions:NSPointerFunctionsObjectPointerPersonality];
    for (EaselPicture *p in _all.objectEnumerator) for (int i = 0; i < kLevels; i++) if (p->pieces[i].sheet) [used addObject:p->pieces[i].sheet];
    [_sheets filterUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(EaselSheet *s, NSDictionary *b) { return [used containsObject:s]; }]];
}

- (void)load:(Wanted *)wanted count:(size_t)n moving:(bool)moving now:(bool)now {
    qsort_b(wanted, n, sizeof *wanted, ^int(const void *a, const void *b) { double d = ((Wanted *)a)->far - ((Wanted *)b)->far; return d < 0 ? -1 : d > 0; });
    dispatch_group_t all = dispatch_group_create();
    size_t most = now ? n : moving ? kMovingAtOnce : kAtOnce;
    for (size_t i = 0; i < n && (now || _loading < most); i++) {
        EaselPicture *p = wanted[i].picture;
        NSString *name = wanted[i].name;
        int level = wanted[i].level;
        double version = wanted[i].version;
        p->asked[level] = version;
        _loading++;
        dispatch_group_async(all, _sharp, ^{
            @autoreleasepool { [self read:name level:level into:p version:version]; }
            self->_loading--;
            self->_changed();
        });
    }
    if (now) {
        os_unfair_lock_unlock(&g_pictures);
        dispatch_group_wait(all, DISPATCH_TIME_FOREVER);
        os_unfair_lock_lock(&g_pictures);
    }
}

- (void)read:(NSString *)name level:(int)level into:(EaselPicture *)p version:(double)version {
    NSURL *file = [NSURL fileURLWithPath:[_folder stringByAppendingFormat:@"/%@%@", name, kSizes[level].suffix]];
    CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)file, NULL);
    NSDictionary *how = @{(id)kCGImageSourceSubsampleFactor : @(kSizes[level].by), (id)kCGImageSourceShouldCache : @NO};
    CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0, (__bridge CFDictionaryRef)how) : NULL;
    if (source) CFRelease(source);
    if (!image) return note([@"no picture at " stringByAppendingString:file.path]);
    size_t w = MIN(CGImageGetWidth(image), 16384u), h = MIN(CGImageGetHeight(image), 16384u);
    void *px = malloc(w * h * 4);
    static CGColorSpaceRef space;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB); });
    CGContextRef c = CGBitmapContextCreate(px, w, h, 8, w * 4, space, (CGBitmapInfo)kCGImageAlphaNoneSkipLast | kCGBitmapByteOrder32Big);
    CGContextSetBlendMode(c, kCGBlendModeCopy);
    CGContextDrawImage(c, CGRectMake(0, (double)h - CGImageGetHeight(image), CGImageGetWidth(image), CGImageGetHeight(image)), image);
    CGContextRelease(c);
    EaselSheet *sheet = [EaselSheet new];
    sheet->texture = texture_of((uint32_t)w, (uint32_t)h, false);
    sheet->bytes = w * h * 4;
    sheet->level = level;
    [sheet->texture replaceRegion:MTLRegionMake2D(0, 0, w, h) mipmapLevel:0 withBytes:px bytesPerRow:w * 4];
    free(px);
    Piece piece = {sheet, 0, 0, 1, 1, (float)h / w, version};
    CGImageRelease(image);
    os_unfair_lock_lock(&g_pictures);
    sheet->usedAt = UINT64_MAX;  // Until it was drawn once.
    if (p->pieces[level].sheet) [_sheets removeObjectIdenticalTo:p->pieces[level].sheet];
    p->pieces[level] = piece;
    [_sheets addObject:sheet];
    os_unfair_lock_unlock(&g_pictures);
}

- (void)trim:(size_t)keep frame:(uint64_t)frame {
    NSMutableArray<EaselSheet *> *unused = [NSMutableArray new];
    for (EaselSheet *s in _sheets) if (s->level > 0 && s->usedAt < frame) [unused addObject:s];
    if (!unused.count) return;
    [unused sortUsingComparator:^NSComparisonResult(EaselSheet *a, EaselSheet *b) { return a->usedAt > b->usedAt ? NSOrderedAscending : a->usedAt < b->usedAt ? NSOrderedDescending : NSOrderedSame; }];
    size_t bytes = 0;
    NSHashTable *gone = [NSHashTable hashTableWithOptions:NSPointerFunctionsObjectPointerPersonality];
    for (EaselSheet *s in unused) if ((bytes += s->bytes) > keep) [gone addObject:s];
    if (!gone.count) return;
    for (EaselPicture *p in _all.objectEnumerator) for (int i = 1; i < kLevels; i++) if (p->pieces[i].sheet && [gone containsObject:p->pieces[i].sheet]) { p->pieces[i] = (Piece){0}; p->asked[i] = 0; }
    [_sheets filterUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(EaselSheet *s, NSDictionary *b) { return ![gone containsObject:s]; }]];
}
@end
