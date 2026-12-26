// A screen that does not exist, for test copies of Easel, so nobody ever sees them. 120 Hz at 2x, like the MacBook's own.
// Stays until this process ends. Prints its number, after placing it where one pixel of its edge touches the real screens, so the mouse does not wander onto it.
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

@interface CGVirtualDisplayDescriptor : NSObject
@property(retain) dispatch_queue_t queue;
@property(retain) NSString *name;
@property unsigned int maxPixelsWide, maxPixelsHigh, productID, vendorID, serialNum;
@property CGSize sizeInMillimeters;
@end
@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned int)w height:(unsigned int)h refreshRate:(double)hz;
@end
@interface CGVirtualDisplaySettings : NSObject
@property(retain) NSArray *modes;
@property unsigned int hiDPI;
@end
@interface CGVirtualDisplay : NSObject
@property(readonly) unsigned int displayID;
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@end

int main(void) {
    @autoreleasepool {
        CGVirtualDisplayDescriptor *d = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
        d.queue = dispatch_get_main_queue();
        d.name = @"Easel tests";
        d.maxPixelsWide = 3200;
        d.maxPixelsHigh = 2000;
        d.sizeInMillimeters = CGSizeMake(345, 215);
        d.vendorID = 0xEA5E;
        d.productID = 1;
        d.serialNum = 1;
        CGVirtualDisplay *display = [[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:d];
        CGVirtualDisplaySettings *s = [NSClassFromString(@"CGVirtualDisplaySettings") new];
        s.hiDPI = 1;
        s.modes = @[[[NSClassFromString(@"CGVirtualDisplayMode") alloc] initWithWidth:1600 height:1000 refreshRate:120]];
        if (!display.displayID || ![display applySettings:s]) { fprintf(stderr, "no virtual display\n"); return 1; }
        [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:1]];

        CGDirectDisplayID all[16];
        uint32_t count = 0;
        CGGetActiveDisplayList(16, all, &count);
        CGFloat right = 0, bottom = 0;
        for (uint32_t i = 0; i < count; i++) {
            if (all[i] == display.displayID) continue;
            CGRect at = CGDisplayBounds(all[i]);
            if (CGRectGetMaxX(at) >= right) { right = CGRectGetMaxX(at); bottom = CGRectGetMaxY(at) - 1; }
        }
        // Below and right of the last real screen, sharing one pixel of its edge. macOS takes nothing less.
        for (int i = 0; i < 5 && CGDisplayBounds(display.displayID).origin.y != bottom; i++) {
            CGDisplayConfigRef config;
            if (CGBeginDisplayConfiguration(&config) == kCGErrorSuccess) {
                CGError set = CGConfigureDisplayOrigin(config, display.displayID, (int32_t)right, (int32_t)bottom);
                CGError done = CGCompleteDisplayConfiguration(config, kCGConfigureForSession);
                if (set || done) fprintf(stderr, "placing it: %d %d\n", set, done);
            }
            [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.5]];
        }
        CGRect at = CGDisplayBounds(display.displayID);
        CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display.displayID);
        printf("%u at %.0f,%.0f %.0fx%.0f %.0f Hz\n", display.displayID, at.origin.x, at.origin.y, at.size.width, at.size.height, CGDisplayModeGetRefreshRate(mode));
        fflush(stdout);
        dispatch_main();
    }
}
