// Words on one sheet, drawn once each and then only placed.
#import "canvas.h"
#import <CoreText/CoreText.h>

static const uint32_t kSide = 2048;
// Sizes words are drawn at. Those between are scaled from the next one up, so zooming does not draw each word again.
static const double kSizes[] = {7, 8, 9.5, 11, 13, 15, 20, 26};
enum { kSizeCount = sizeof kSizes / sizeof *kSizes, kWeights = 4 };
static const double kTall = 1.35;
static const int kNewInAFrame = 16;
static const uint32_t kWidest = 1024;

@implementation EaselWords {
    NSMutableDictionary<NSString *, NSValue *> *_known[kWeights][kSizeCount];
    double _scale;
    uint32_t _x, _y, _row;
    int _new;
    bool _full, _all;
}

- (instancetype)init {
    self = [super init];
    _texture = [chip() newTextureWithDescriptor:[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR8Unorm width:kSide height:kSide mipmapped:NO]];
    return self;
}

- (bool)isWaiting { return _full || (_new > kNewInAFrame && !_all); }

- (void)startFrame:(bool)all {
    _new = 0;
    _all = all;
    if (_full) [self clear];
}

- (void)clear {
    for (int w = 0; w < kWeights; w++) for (int s = 0; s < kSizeCount; s++) _known[w][s] = nil;
    _x = _y = _row = 0;
    _full = false;
}

- (bool)word:(NSString *)text size:(double)size scale:(double)scale weight:(int)weight into:(Word *)word drawn:(double *)drawn {
    if (scale != _scale) { [self clear]; _scale = scale; }
    int s = 0, w = MIN(MAX(weight / 100 - 4, 0), kWeights - 1);
    while (s < kSizeCount - 1 && kSizes[s] * scale < size - 0.01) s++;
    *drawn = round(kSizes[s] * scale);
    NSMutableDictionary *known = _known[w][s] ?: (_known[w][s] = [NSMutableDictionary new]);
    NSValue *found = known[text];
    if (found) { [found getValue:word size:sizeof *word]; return true; }
    if (_full || (++_new > kNewInAFrame && !_all)) return false;

    static const NSFontWeight *weights[] = {&NSFontWeightRegular, &NSFontWeightMedium, &NSFontWeightSemibold, &NSFontWeightBold};
    NSAttributedString *styled = [[NSAttributedString alloc] initWithString:text attributes:@{(id)kCTFontAttributeName : [NSFont systemFontOfSize:*drawn weight:*weights[w]], (id)kCTForegroundColorFromContextAttributeName : @YES}];
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)styled);
    uint32_t wide = MIN(kWidest, (uint32_t)ceil(CTLineGetTypographicBounds(line, NULL, NULL, NULL)) + 2), high = (uint32_t)ceil(*drawn * kTall);
    if (_x + wide > kSide) { _x = 0; _y += _row; _row = 0; }
    if (_y + high > kSide) { CFRelease(line); _full = true; return false; }
    uint8_t *px = calloc(wide, high);
    CGContextRef c = CGBitmapContextCreate(px, wide, high, 8, wide, NULL, (CGBitmapInfo)kCGImageAlphaOnly);
    CGContextSetTextPosition(c, 0, high - round(*drawn));
    CTLineDraw(line, c);
    CGContextRelease(c);
    CFRelease(line);
    [_texture replaceRegion:MTLRegionMake2D(_x, _y, wide, high) mipmapLevel:0 withBytes:px bytesPerRow:wide];
    free(px);
    float side = kSide;
    *word = (Word){_x / side, _y / side, (_x + wide) / side, (_y + high) / side, wide, high};
    known[text] = [NSValue valueWithBytes:word objCType:@encode(Word)];
    _x += wide + 1;
    _row = MAX(_row, high + 1);
    return true;
}
@end
