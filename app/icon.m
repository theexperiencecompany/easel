// Draws the app icon as an .iconset folder: two frames on a canvas, the front one being drawn.
#import <AppKit/AppKit.h>

static void frame(CGFloat x, CGFloat y, CGFloat w, CGFloat h, NSColor *fill, CGFloat shade) {
    [NSGraphicsContext saveGraphicsState];
    NSShadow *s = [NSShadow new];
    s.shadowColor = [NSColor colorWithWhite:0 alpha:shade];
    s.shadowBlurRadius = 40;
    s.shadowOffset = NSMakeSize(0, -14);
    [s set];
    [fill setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(x, y, w, h) xRadius:44 yRadius:44] fill];
    [NSGraphicsContext restoreGraphicsState];
}

static void bar(CGFloat x, CGFloat y, CGFloat w, CGFloat h, NSColor *c) {
    [c setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(x, y, w, h) xRadius:MIN(h / 2, 26) yRadius:MIN(h / 2, 26)] fill];
}

static void draw(void) {
    NSBezierPath *tile = [NSBezierPath bezierPathWithRoundedRect:NSMakeRect(100, 100, 824, 824) xRadius:186 yRadius:186];
    NSGradient *g = [[NSGradient alloc] initWithStartingColor:[NSColor colorWithSRGBRed:0.99 green:0.62 blue:0.32 alpha:1]
                                                  endingColor:[NSColor colorWithSRGBRed:0.93 green:0.28 blue:0.30 alpha:1]];
    [g drawInBezierPath:tile angle:-90];
    [tile addClip];
    frame(232, 420, 330, 372, [NSColor colorWithWhite:1 alpha:0.5], 0.10);
    frame(392, 232, 400, 440, NSColor.whiteColor, 0.24);
    NSColor *ink = [NSColor colorWithSRGBRed:0.93 green:0.34 blue:0.31 alpha:1];
    bar(440, 566, 190, 44, ink);
    bar(440, 496, 304, 28, [ink colorWithAlphaComponent:0.28]);
    bar(440, 446, 250, 28, [ink colorWithAlphaComponent:0.28]);
    bar(440, 286, 304, 112, [ink colorWithAlphaComponent:0.16]);
}

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    NSString *dir = @(argv[1]);
    [NSFileManager.defaultManager createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    for (int size = 16; size <= 512; size *= 2) {
        for (int scale = 1; scale <= 2; scale++) {
            int px = size * scale;
            NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:px pixelsHigh:px bitsPerSample:8 samplesPerPixel:4
                hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
            NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
            CGContextScaleCTM(NSGraphicsContext.currentContext.CGContext, px / 1024.0, px / 1024.0);
            draw();
            NSString *name = [NSString stringWithFormat:@"icon_%dx%d%s.png", size, size, scale == 2 ? "@2x" : ""];
            [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:[dir stringByAppendingPathComponent:name] atomically:YES];
        }
    }
    return 0;
}
