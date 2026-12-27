// Drives a running Easel from inside its own process, for checks that must not touch the person's
// mouse, keyboard or other windows. Loaded with DYLD_INSERT_LIBRARIES by `drive.sh`; not in the app.
//
// Events are posted to NSApp's own queue, so they take the same way through Blood's event pump as
// real ones. Each line written to $EASEL_DRIVE is a command; answers go to stderr.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/sysctl.h>

@interface WKWebView (Driver)
- (void)_setWindowOcclusionDetectionEnabled:(BOOL)on;
- (void)_killWebContentProcessAndResetState;
@property (nonatomic, readonly) pid_t _webProcessIdentifier;
@property (nonatomic, readonly) pid_t _gpuProcessIdentifier;
@property (nonatomic, readonly) pid_t _networkProcessIdentifier;
@end

// The tab on screen.
static NSWindow *window(void) {
    for (NSWindow *w in NSApp.windows) if ((w.styleMask & NSWindowStyleMaskTitled) && w.visible && (!w.tabGroup || w.tabGroup.selectedWindow == w)) return w;
    return nil;
}

static void find_web(NSView *v, NSMutableArray *out) {
    if ([v isKindOfClass:WKWebView.class]) [out addObject:v];
    for (NSView *s in v.subviews) find_web(s, out);
}

// The canvas is 0 and the picture page 1, whichever window they are in: a video takes its page to the full screen.
static WKWebView *web(int which) {
    NSMutableArray<WKWebView *> *all = [NSMutableArray new];
    for (NSWindow *w in NSApp.windows) find_web(w.contentView.superview ?: w.contentView, all);
    for (WKWebView *v in all) if ([v.URL.path isEqual:@"/render"] == (which == 1)) return v;
    return nil;
}

// x and y count from the window's top left, as a picture of it does.
static NSPoint at(double x, double y) { return NSMakePoint(x, window().frame.size.height - y); }

static void mouse(NSEventType type, double x, double y, int clicks) {
    NSEvent *e = [NSEvent mouseEventWithType:type location:at(x, y) modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                                windowNumber:window().windowNumber context:nil eventNumber:0 clickCount:clicks pressure:type == NSEventTypeLeftMouseDown];
    [NSApp postEvent:e atStart:NO];
}

static void key(NSString *chars, int code, NSEventModifierFlags mods) {
    for (int up = 0; up < 2; up++) {
        NSEvent *e = [NSEvent keyEventWithType:up ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint modifierFlags:mods
                                     timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window().windowNumber context:nil
                                    characters:chars charactersIgnoringModifiers:chars isARepeat:NO keyCode:(unsigned short)code];
        [NSApp postEvent:e atStart:NO];
    }
}

// The page only takes the mouse in the key window of the active app. This says it is, without
// taking the keyboard away from what the person is doing.
@interface NSWindow (Driver)
@end
@implementation NSWindow (Driver)
- (BOOL)driver_isKeyWindow { return self == window(); }
- (BOOL)driver_looksActive { return YES; }
@end
@interface NSApplication (Driver)
@end
@implementation NSApplication (Driver)
- (BOOL)driver_isActive { return YES; }
- (NSWindow *)driver_keyWindow { return window(); }
@end

// What would open in the browser is only written down.
@interface NSWorkspace (Driver)
@end
@implementation NSWorkspace (Driver)
- (BOOL)driver_openURL:(NSURL *)url {
    fprintf(stderr, "browser %s\n", url.absoluteString.UTF8String);
    return YES;
}
@end

static NSSegmentedControl *tab_control(void) {
    for (NSToolbarItem *item in window().toolbar.items) if ([item.view isKindOfClass:NSSegmentedControl.class]) return (NSSegmentedControl *)item.view;
    return nil;
}

// Pulls the window's right and lower edge in and out for some seconds, a step for each refresh of a 120 Hz display.
static void resize(double seconds) {
    static dispatch_source_t timer;
    __block int i = 0;
    __block double all = 0, worst = 0;
    NSRect from = window().frame;
    int most = (int)(seconds * 120);
    timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, DISPATCH_TIMER_STRICT, dispatch_get_main_queue());
    dispatch_source_set_timer(timer, DISPATCH_TIME_NOW, NSEC_PER_SEC / 120, 0);
    dispatch_source_set_event_handler(timer, ^{
        if (i++ >= most) {
            [window() setFrame:from display:YES];
            fprintf(stderr, "resize %d steps, %.1f ms each, worst %.1f\n", most, all / most, worst);
            return dispatch_source_cancel(timer);
        }
        double by = 150 * (1 - cos(i / 120.0 * M_PI)), start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6;
        [window() setFrame:NSMakeRect(from.origin.x, from.origin.y + by, from.size.width - by, from.size.height - by) display:YES];
        [CATransaction flush];
        double took = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6 - start;
        all += took;
        worst = MAX(worst, took);
    });
    dispatch_resume(timer);
}

static void swap(Class c, SEL a, SEL b) { method_exchangeImplementations(class_getInstanceMethod(c, a), class_getInstanceMethod(c, b)); }

static void post_cg(CGEventRef cg, double x, double y) {
    NSPoint p = [window() convertPointToScreen:at(x, y)];
    CGEventSetLocation(cg, CGPointMake(p.x, NSMaxY(NSScreen.screens[0].frame) - p.y));
    CGEventSetIntegerValueField(cg, 91, window().windowNumber);
    CGEventSetIntegerValueField(cg, 92, window().windowNumber);
    CGEventSetIntegerValueField(cg, 51, window().windowNumber);
    CGEventSetTimestamp(cg, clock_gettime_nsec_np(CLOCK_UPTIME_RAW));
    // Or it has the keys the person at this Mac holds right now.
    CGEventSetFlags(cg, 0);
    // Only the window server normally fills this in.
    void (*locate)(CGEventRef, CGPoint) = (void (*)(CGEventRef, CGPoint))dlsym(RTLD_DEFAULT, "CGEventSetWindowLocation");
    if (locate) locate(cg, CGPointMake(x, y));
    NSEvent *e = [NSEvent eventWithCGEvent:cg];
    [NSApp postEvent:e atStart:NO];
    CFRelease(cg);
}

static void wheel(double x, double y, int dy, int phase) {
    CGEventRef cg = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, dy);
    CGEventSetIntegerValueField(cg, kCGScrollWheelEventIsContinuous, 1);
    CGEventSetIntegerValueField(cg, kCGScrollWheelEventScrollPhase, phase);
    post_cg(cg, x, y);
}

static void pinch(double x, double y, double by, int phase) {
    CGEventRef cg = CGEventCreate(NULL);
    CGEventSetType(cg, 29);
    CGEventSetIntegerValueField(cg, 110, 8);
    CGEventSetIntegerValueField(cg, 132, phase);
    CGEventSetDoubleValueField(cg, 113, by);
    post_cg(cg, x, y);
}

// Moves the canvas for some seconds as a hand on the trackpad does, an event for each refresh of a 120 Hz display.
static void moves(NSString *how, double x, double y, double seconds) {
    // The page draws as if it were on screen, wherever the window is.
    [web(0) _setWindowOcclusionDetectionEnabled:NO];
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidChangeOcclusionStateNotification object:window()];
    __block int i = 0;
    int most = (int)(seconds * 120);
    bool flick = [how isEqual:@"flick"], zoom = [how isEqual:@"pinch"];
    static dispatch_source_t timer;
    timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, DISPATCH_TIMER_STRICT, dispatch_get_main_queue());
    dispatch_source_set_timer(timer, DISPATCH_TIME_NOW, NSEC_PER_SEC / 120, 0);
    dispatch_source_set_event_handler(timer, ^{
        if (i > most) return dispatch_source_cancel(timer);
        if (zoom) {
            pinch(x, y, i == 0 || i == most ? 0 : 0.012 * (i / 120 % 2 ? -1 : 1), i == 0 ? 1 : i == most ? 4 : 2);
        } else {
            // A flick: a tenth of a second of finger, then momentum that dies away over a second, back and forth.
            int at = flick ? i % 132 : i;
            int way = flick ? (i / 132 % 2 ? -1 : 1) : (i / 120 % 2 ? -1 : 1);
            bool coasting = flick && at > 12;
            double speed = flick ? (coasting ? 60 * exp(-(at - 12) / 30.0) : 60) : 4;
            CGEventRef cg = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, (int)lround(speed * way), (int)lround(speed * way * 0.4));
            CGEventSetIntegerValueField(cg, kCGScrollWheelEventIsContinuous, 1);
            if (coasting) CGEventSetIntegerValueField(cg, kCGScrollWheelEventMomentumPhase, at == 13 ? 1 : at == 131 ? 3 : 2);
            else CGEventSetIntegerValueField(cg, kCGScrollWheelEventScrollPhase, at == 0 ? 1 : (flick && at == 12) || i == most ? 4 : 2);
            post_cg(cg, x, y);
        }
        i++;
    });
    dispatch_resume(timer);
}

typedef CGImageRef (*CaptureFn)(CGRect, uint32_t, uint32_t, uint32_t);

static void shot(NSString *path) {
    CaptureFn capture = (CaptureFn)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    // With the search open, what lies over the window belongs to the picture.
    bool over = false;
    for (NSWindow *w in window().childWindows) over |= w.visible;
    const NSRect f = window().frame;
    const CGRect all = CGRectMake(f.origin.x, NSMaxY(NSScreen.screens[0].frame) - NSMaxY(f), f.size.width, f.size.height);
    CGImageRef cg = capture ? capture(over ? all : CGRectNull, kCGWindowListOptionIncludingWindow | (over ? kCGWindowListOptionOnScreenAboveWindow : 0), (uint32_t)window().windowNumber,
                                      kCGWindowImageBoundsIgnoreFraming | kCGWindowImageBestResolution) : NULL;
    if (!cg) { fprintf(stderr, "shot failed\n"); return; }
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cg];
    [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:path atomically:YES];
    fprintf(stderr, "shot %zux%zu %s\n", CGImageGetWidth(cg), CGImageGetHeight(cg), path.UTF8String);
    CGImageRelease(cg);
}

enum { kLine = 50 };
typedef struct { double left, right, top, bottom; } Found;

// Where a magenta mark in a live design is, which the page draws, and the blue ring around the design, which the canvas draws.
static size_t g_hidden;  // How much of the left the sidebar covers. It has blue of its own.
static bool find(const uint8_t *px, size_t w, size_t h, Found of[2]) {
    // Only long straight lines count: a design may have a blue dot of its own.
    int *across[2] = {calloc(w, sizeof(int)), calloc(w, sizeof(int))}, *down[2] = {calloc(h, sizeof(int)), calloc(h, sizeof(int))};
    for (size_t r = 0; r < h; r++) for (size_t q = g_hidden; q < w; q++) {
        const uint8_t *p = px + (r * w + q) * 4;
        const int which = p[0] > 200 && p[1] < 70 && p[2] > 200 ? 0 : p[2] - p[0] > 36 && p[0] < 90 && (p[2] - p[0]) * 4 > (p[1] - p[0]) * 7 && (p[2] - p[0]) * 4 < (p[1] - p[0]) * 10 ? 1 : -1;
        if (which < 0) continue;
        across[which][q]++;
        down[which][r]++;
    }
    for (int which = 0; which < 2; which++) {
        of[which] = (Found){1e9, -1, 1e9, -1};
        for (size_t q = 0; q < w; q++) if (across[which][q] > kLine) { of[which].left = MIN(of[which].left, q); of[which].right = MAX(of[which].right, q); }
        // Its upper and lower edge are as long as it is wide, which nothing else is.
        const double wide = (of[which].right - of[which].left) * 0.85;
        for (size_t r = 0; r < h; r++) if (down[which][r] > MAX(kLine, wide)) { of[which].top = MIN(of[which].top, r); of[which].bottom = MAX(of[which].bottom, r); }
        free(across[which]);
        free(down[which]);
    }
    return of[0].right > 0 && of[0].bottom > 0 && of[1].right > 0 && of[1].bottom > 0;
}

typedef struct { double x, y, zoom; } Eye;
static NSView *surface(void) {
    NSMutableArray *todo = [NSMutableArray arrayWithObject:window().contentView];
    while (todo.count) {
        NSView *v = todo.lastObject;
        [todo removeLastObject];
        if ([NSStringFromClass(v.class) isEqual:@"EaselSurface"]) return v;
        [todo addObjectsFromArray:v.subviews];
    }
    return nil;
}
static Eye eye(void) { NSView *v = surface(); return v ? ((Eye(*)(id, SEL))objc_msgSend)(v, NSSelectorFromString(@"camera")) : (Eye){0}; }

// What a hand does at (x, y), written as steps: p dx dy ms, z doublings ms, b dx dy doublings ms (both at once), w ms, f dx dy (a flick that runs out).
// All the while, and for half a second after, the window is looked at: the mark in the live design has to stay where the ring around it says.
static bool g_blind;
static void play(double x, double y, NSArray<NSString *> *w, NSString *name) {
    enum { kPan = 1, kZoom = 2, kCoast = 4 };
    typedef struct { double dx, dy, zoom; int kind, pan, pinch; } Tick;
    NSMutableData *ticks = [NSMutableData new];
    Eye before = eye();
    g_hidden = (size_t)[[surface() valueForKey:@"covered"] edgeInsetsValue].left;
    __block double sumX = 0, sumY = 0, sumZoom = 0;
    __block bool pinched = false;  // Then where it ends depends on the order too.
    for (NSUInteger i = 0; i < w.count;) {
        NSString *what = w[i];
        double (^n)(NSUInteger) = ^double(NSUInteger k) { return i + k < w.count ? w[i + k].doubleValue : 0; };
        double dx = 0, dy = 0, zoom = 0, ms = 0;
        int kind = 0;
        if ([what isEqual:@"p"]) { dx = n(1); dy = n(2); ms = n(3); kind = kPan; i += 4; }
        else if ([what isEqual:@"z"]) { zoom = n(1); ms = n(2); kind = kZoom; i += 3; }
        else if ([what isEqual:@"b"]) { dx = n(1); dy = n(2); zoom = n(3); ms = n(4); kind = kPan | kZoom; i += 5; }
        else if ([what isEqual:@"w"]) { ms = n(1); i += 2; }
        else if ([what isEqual:@"f"]) { dx = n(1); dy = n(2); ms = 80; kind = kPan | kCoast; i += 3; }
        else { i++; continue; }
        const int most = MAX(1, (int)(ms * 0.12));
        pinched |= kind & kZoom;
        sumX += dx; sumY += dy; sumZoom += zoom;
        for (int k = 0; k < most; k++) {
            Tick t = {dx / most, dy / most, zoom / most, kind, k == 0 ? 1 : k == most - 1 ? 4 : 2, k == 0 ? 1 : k == most - 1 ? 4 : 2};
            [ticks appendBytes:&t length:sizeof t];
        }
        if (kind & kCoast) for (int k = 0; k < 90; k++) {
            const double by = exp(-k / 22.0);
            Tick t = {dx / most * by, dy / most * by, 0, kCoast, k == 0 ? 1 : k == 89 ? 4 : 2, 0};
            sumX += t.dx; sumY += t.dy;
            [ticks appendBytes:&t length:sizeof t];
        }
    }
    const int most = (int)(ticks.length / sizeof(Tick));
    static dispatch_source_t timer;
    __block int i = 0;
    __block bool going = true;
    __block double overX = 0, overY = 0, ended = 0;
    __block Eye after = {0};
    timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, DISPATCH_TIMER_STRICT, dispatch_get_main_queue());
    dispatch_source_set_timer(timer, DISPATCH_TIME_NOW, NSEC_PER_SEC / 120, 0);
    dispatch_source_set_event_handler(timer, ^{
        if (i >= most + 72) { after = eye(); going = false; return dispatch_source_cancel(timer); }
        if (i >= most) { if (i++ == most) ended = CACurrentMediaTime(); return; }
        const Tick t = ((const Tick *)ticks.bytes)[i++];
        if (t.kind & kZoom) pinch(x, y, exp2(t.zoom / 1.5) - 1, t.pinch);
        if (t.kind & (kPan | kCoast)) {
            // Whole points go out, and what is left over goes with the next.
            overX += t.dx; overY += t.dy;
            const int px = (int)lround(overX), py = (int)lround(overY);
            overX -= px; overY -= py;
            CGEventRef cg = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, py, px);
            CGEventSetIntegerValueField(cg, kCGScrollWheelEventIsContinuous, 1);
            CGEventSetIntegerValueField(cg, t.kind & kPan ? kCGScrollWheelEventScrollPhase : kCGScrollWheelEventMomentumPhase, t.pan == 4 && !(t.kind & kPan) ? 3 : t.pan);
            post_cg(cg, x, y);
        }
    });
    dispatch_resume(timer);
    if (g_blind) return;
    const uint32_t number = (uint32_t)window().windowNumber;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        CaptureFn capture = (CaptureFn)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
        NSMutableArray *looks = [NSMutableArray new], *times = [NSMutableArray new];
        while (going) @autoreleasepool {
            const double t = CACurrentMediaTime();
            CGImageRef cg = capture(CGRectNull, kCGWindowListOptionIncludingWindow, number, kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution);
            if (!cg) continue;
            // Unpacked now, or it would show a later moment. Looked at after.
            const size_t w = CGImageGetWidth(cg), h = CGImageGetHeight(cg);
            NSMutableData *px = [NSMutableData dataWithLength:w * h * 4];
            static CGColorSpaceRef space;
            if (!space) space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
            CGContextRef c = CGBitmapContextCreate(px.mutableBytes, w, h, 8, w * 4, space, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
            CGContextSetBlendMode(c, kCGBlendModeCopy);
            CGContextDrawImage(c, CGRectMake(0, 0, w, h), cg);
            CGContextRelease(c);
            CGImageRelease(cg);
            [looks addObject:@[ px, @(w), @(h) ]];
            [times addObject:@(t)];
        }
        int seen = 0, bad = 0, gone = 0;
        double restX = NAN, restY = 0, restWide = 0;  // As they lie before anything moves.
        double worst = 0, first = [times.firstObject doubleValue];
        NSMutableString *told = [NSMutableString new];
        for (NSUInteger k = 0; k < looks.count; k++) {
            Found of[2];
            const bool both = find([looks[k][0] bytes], [looks[k][1] unsignedLongValue], [looks[k][2] unsignedLongValue], of);
            const double t = ([times[k] doubleValue] - first) * 1000;
            const char *when = ended && [times[k] doubleValue] > ended ? "after" : "moving";
            if (!both) { gone++; continue; }
            // The mark is the middle 76% of the design, and the ring lies around the design.
            const double ringW = of[1].right - of[1].left, markW = of[0].right - of[0].left, ringH = of[1].bottom - of[1].top, markH = of[0].bottom - of[0].top;
            const double dx = (of[0].left + of[0].right - of[1].left - of[1].right) / 2, dy = (of[0].top + of[0].bottom - of[1].top - of[1].bottom) / 2;
            // Cut off by the window's edge it says nothing.
            if (of[1].left < g_hidden + 3 || of[1].top < 3 || ringH < ringW * 1.7) { gone++; continue; }
            if (isnan(restX)) { restX = dx; restY = dy; restWide = ringW - markW / 0.76; }
            const double grown = markW - (ringW - restWide) * 0.76, off = MAX(hypot(dx - restX, dy - restY), fabs(grown));
            seen++;
            worst = MAX(worst, off);
            if (off > 2.5) {
                bad++;
                if (off > 12) {
                    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:[looks[k][1] integerValue] pixelsHigh:[looks[k][2] integerValue] bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
                                                                               colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:[looks[k][1] integerValue] * 4 bitsPerPixel:32];
                    memcpy(rep.bitmapData, [looks[k][0] bytes], [looks[k][0] length]);
                    NSString *file = [NSString stringWithFormat:@"%@/bad-%@-%.0f.png", [NSString stringWithUTF8String:getenv("EASEL_DRIVE")].stringByDeletingLastPathComponent, [name componentsSeparatedByString:@":"][0], t];
                    [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:file atomically:YES];
                }
                if (off > worst - 0.01 || bad <= 3) [told appendFormat:@"\n     %4.0f ms %s: off by %.0f, %.0f and %.0f too wide (design %.0f x %.0f, mark %.0f x %.0f)", t, when, dx - restX, dy - restY, grown, ringW, ringH, markW, markH];
            }
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            const double by = after.zoom / before.zoom, movedX = after.x - (x - (x - before.x) * by), movedY = after.y - (y - (y - before.y) * by);
            fprintf(stderr, "play %-26s %3d looks, %d bad, worst %.0f, %d unseen | asked %.0f %.0f x%.2f, moved %.0f %.0f x%.2f%s%s\n", name.UTF8String, seen, bad, worst, gone, sumX, sumY, exp2(sumZoom), movedX, movedY, by, pinched || hypot(movedX - sumX, movedY - sumY) < 3 ? "" : " LOST", told.UTF8String);
        });
    });
}

// Milliseconds since the process was started.
static double age(void) {
    struct kinfo_proc p;
    size_t n = sizeof p;
    int mib[4] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()};
    sysctl(mib, 4, &p, &n, NULL, 0);
    struct timeval now, t = p.kp_proc.p_starttime;
    gettimeofday(&now, NULL);
    return (now.tv_sec - t.tv_sec) * 1000.0 + (now.tv_usec - t.tv_usec) / 1000.0;
}

static void tree(NSView *v, int depth, int most) {
    fprintf(stderr, "%*s%s %s%s\n", depth * 2, "", NSStringFromClass(v.class).UTF8String, NSStringFromRect(v.frame).UTF8String, v.hidden ? " hidden" : "");
    if (depth < most) for (NSView *s in v.subviews) tree(s, depth + 1, most);
}

static NSString *g_last = @"nothing";
static void run(NSString *line) {
    NSArray<NSString *> *w = [line componentsSeparatedByString:@" "];
    NSString *(^arg)(NSUInteger) = ^NSString *(NSUInteger i) { return i < w.count ? w[i] : @"0"; };
    double x = arg(1).doubleValue, y = arg(2).doubleValue;
    NSString *what = w[0];
    if ([what isEqual:@"shot"]) shot(arg(1));
    else if ([what isEqual:@"key-window"]) {
        swap(NSWindow.class, @selector(isKeyWindow), @selector(driver_isKeyWindow));
        swap(NSWindow.class, @selector(isMainWindow), @selector(driver_isKeyWindow));
        // How AppKit asks whether to draw a window as the active one.
        for (NSString *name in @[ @"_hasActiveAppearance", @"_hasKeyAppearance", @"_hasMainAppearance" ]) {
            Method real = class_getInstanceMethod(NSWindow.class, NSSelectorFromString(name));
            if (real) method_setImplementation(real, class_getMethodImplementation(NSWindow.class, @selector(driver_looksActive)));
        }
        swap(NSApplication.class, @selector(mainWindow), @selector(driver_keyWindow));
        swap(NSApplication.class, @selector(isActive), @selector(driver_isActive));
        swap(NSApplication.class, @selector(keyWindow), @selector(driver_keyWindow));
        class_replaceMethod(NSClassFromString(@"EaselWebView"), @selector(acceptsFirstMouse:), imp_implementationWithBlock(^BOOL(id self, NSEvent *e) { return YES; }), "B@:@");
        // Behind other windows the page counts as hidden and takes no mouse.
        [web(0) _setWindowOcclusionDetectionEnabled:NO];
        // And without App Nap, which slows a covered app to five frames a second after half a minute.
        static id awake;
        awake = awake ?: [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiated | NSActivityLatencyCritical reason:@"measuring"];
        [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidBecomeKeyNotification object:window()];
        [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidBecomeMainNotification object:window()];
        [NSNotificationCenter.defaultCenter postNotificationName:NSApplicationDidBecomeActiveNotification object:NSApp];
        for (NSWindow *w in NSApp.windows) [w.contentView.superview setNeedsDisplay:YES];
    } else if ([what isEqual:@"move"]) mouse(NSEventTypeMouseMoved, x, y, 0);
    else if ([what isEqual:@"over"]) {
        // What the page's own tracking area would tell it, were the real pointer there.
        NSEvent *e = [NSEvent mouseEventWithType:NSEventTypeMouseMoved location:at(x, y) modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                                    windowNumber:window().windowNumber context:nil eventNumber:0 clickCount:0 pressure:0];
        for (NSTrackingArea *a in web(0).trackingAreas) if ([a.owner respondsToSelector:@selector(mouseMoved:)]) [(NSResponder *)a.owner mouseMoved:e];
    } else if ([what isEqual:@"click"]) {
        g_last = [NSString stringWithFormat:@"%.0f %.0f %@", x, y, NSStringFromClass([window().contentView.superview hitTest:at(x, y)].class)];
        mouse(NSEventTypeMouseMoved, x, y, 0);
        mouse(NSEventTypeLeftMouseDown, x, y, 1);
        mouse(NSEventTypeLeftMouseUp, x, y, 1);
    } else if ([what isEqual:@"scroll"]) {
        wheel(x, y, 0, 1);
        for (int i = 0; i < 5; i++) wheel(x, y, arg(3).intValue / 5, 2);
        wheel(x, y, 0, 4);
    } else if ([what isEqual:@"play"]) {
        // play <x> <y> <name> <steps>
        if (w.count > 4) play(x, y, [w subarrayWithRange:NSMakeRange(4, w.count - 4)], arg(3));
    } else if ([what isEqual:@"hand"]) {
        // The same, and nobody looks.
        g_blind = true;
        if (w.count > 3) play(x, y, [w subarrayWithRange:NSMakeRange(3, w.count - 3)], @"hand");
        g_blind = false;
    } else if ([what isEqual:@"look-at"]) {
        // Puts the canvas where a test starts: look-at <x> <y> <zoom>
        ((void (*)(id, SEL, Eye))objc_msgSend)(surface(), NSSelectorFromString(@"flyTo:"), (Eye){x, y, arg(3).doubleValue});
    } else if ([what isEqual:@"drag"]) {
        // drag <x> <y> <dx> <dy>: the mouse button held, in twenty steps.
        const double dx = arg(3).doubleValue / 20, dy = arg(4).doubleValue / 20;
        mouse(NSEventTypeLeftMouseDown, x, y, 1);
        for (int i = 1; i <= 20; i++) {
            CGEventRef cg = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseDragged, CGPointZero, kCGMouseButtonLeft);
            CGEventSetIntegerValueField(cg, kCGMouseEventDeltaX, (int64_t)round(dx * i) - (int64_t)round(dx * (i - 1)));
            CGEventSetIntegerValueField(cg, kCGMouseEventDeltaY, (int64_t)round(dy * i) - (int64_t)round(dy * (i - 1)));
            post_cg(cg, x + dx * i, y + dy * i);
        }
        mouse(NSEventTypeLeftMouseUp, x + dx * 20, y + dy * 20, 1);
    } else if ([what isEqual:@"twice"]) {
        for (int n = 1; n <= 2; n++) { mouse(NSEventTypeLeftMouseDown, x, y, n); mouse(NSEventTypeLeftMouseUp, x, y, n); }
    } else if ([what isEqual:@"eye"]) {
        Eye e = eye();
        fprintf(stderr, "eye %.1f %.1f %.4f\n", e.x, e.y, e.zoom);
    } else if ([what isEqual:@"collect"]) {
        // Frees what no page uses any more, so what is left is what something holds.
        for (NSString *name in @[@"_garbageCollectJavaScriptObjectsForTesting"]) {
            SEL sel = NSSelectorFromString(name);
            id pool = web(0).configuration.processPool;
            fprintf(stderr, "collect %d\n", [pool respondsToSelector:sel]);
            if ([pool respondsToSelector:sel]) ((void (*)(id, SEL))objc_msgSend)(pool, sel);
        }
    } else if ([what isEqual:@"where"]) {
        // where <design>: its middle in the window, how big it is there, and whether the canvas has the ring on it.
        id scene = [surface() valueForKey:@"scene"], design = ((id (*)(id, SEL, id))objc_msgSend)(scene, NSSelectorFromString(@"designNamed:"), arg(1));
        if (!design) { fprintf(stderr, "where %s none\n", arg(1).UTF8String); return; }
        const CGRect r = *(CGRect *)((char *)(__bridge void *)design + ivar_getOffset(class_getInstanceVariable([design class], "rect")));
        NSString *focused = object_getIvar(scene, class_getInstanceVariable([scene class], "focused"));
        const Eye e = eye();
        fprintf(stderr, "where %s %.1f %.1f %.1f %.1f %d\n", arg(1).UTF8String, e.x + CGRectGetMidX(r) * e.zoom, e.y + CGRectGetMidY(r) * e.zoom, r.size.width * e.zoom, r.size.height * e.zoom, [focused isEqual:arg(1)]);
    } else if ([what isEqual:@"beat"]) {
        // The longest the main thread did not answer since this was last asked, in ms.
        static double most, asked;
        static dispatch_source_t timer;
        if (!timer) {
            timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, DISPATCH_TIMER_STRICT, dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0));
            dispatch_source_set_timer(timer, DISPATCH_TIME_NOW, 10 * NSEC_PER_MSEC, 0);
            dispatch_source_set_event_handler(timer, ^{
                if (asked) return;
                asked = CACurrentMediaTime();
                dispatch_async(dispatch_get_main_queue(), ^{ most = MAX(most, CACurrentMediaTime() - asked); asked = 0; });
            });
            dispatch_resume(timer);
        }
        fprintf(stderr, "beat %.0f\n", most * 1000);
        most = 0;
    } else if ([what isEqual:@"under"]) {
        // What the last click went to.
        NSView *glass = nil;
        for (NSView *v in surface().superview.subviews) if ([NSStringFromClass(v.class) isEqual:@"EaselGlass"]) glass = v;
        NSMutableString *boxes = [NSMutableString new];
        for (NSValue *b in [glass valueForKey:@"boxes"]) [boxes appendFormat:@" [%.0f %.0f %.0f %.0f]", b.rectValue.origin.x, b.rectValue.origin.y, b.rectValue.size.width, b.rectValue.size.height];
        fprintf(stderr, "under %s claims%s\n", g_last.UTF8String, boxes.UTF8String);
    } else if ([what isEqual:@"rest"]) {
        // The pointer stays there, as the canvas itself is told.
        NSEvent *e = [NSEvent mouseEventWithType:NSEventTypeMouseMoved location:at(x, y) modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                                    windowNumber:window().windowNumber context:nil eventNumber:0 clickCount:0 pressure:0];
        [[window().contentView.superview hitTest:at(x, y)] mouseMoved:e];
    } else if ([what isEqual:@"notch"]) {
        // A mouse wheel, one notch.
        CGEventRef cg = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitLine, 1, arg(3).intValue);
        post_cg(cg, x, y);
    } else if ([what isEqual:@"pinch"]) {
        pinch(x, y, 0, 1);
        for (int i = 0; i < 5; i++) pinch(x, y, arg(3).doubleValue / 5, 2);
        pinch(x, y, 0, 4);
    } else if ([what isEqual:@"slow"] || [what isEqual:@"flick"] || [what isEqual:@"zoom"]) {
        moves([what isEqual:@"zoom"] ? @"pinch" : what, x, y, arg(3).doubleValue);
    } else if ([what isEqual:@"key"]) {
        NSEventModifierFlags mods = 0;
        NSString *m = arg(3);
        if ([m containsString:@"cmd"]) mods |= NSEventModifierFlagCommand;
        if ([m containsString:@"ctrl"]) mods |= NSEventModifierFlagControl;
        if ([m containsString:@"shift"]) mods |= NSEventModifierFlagShift;
        if ([m containsString:@"opt"]) mods |= NSEventModifierFlagOption;
        NSDictionary *named = @{@"tab": mods & NSEventModifierFlagShift ? @"\x19" : @"\t", @"space": @" "};
        key(named[arg(1)] ?: arg(1), arg(2).intValue, mods);
    } else if ([what isEqual:@"size"]) {
        NSRect f = window().frame;
        [window() setFrame:NSMakeRect(f.origin.x, NSMaxY(f) - y, x, y) display:YES];
    } else if ([what isEqual:@"toolbar"]) {
        window().toolbar.visible = x != 0;
    } else if ([what isEqual:@"hover"]) {
        // Tracking areas only answer to the real mouse, so the view under the point is told directly.
        NSEvent *e = [NSEvent mouseEventWithType:NSEventTypeMouseMoved location:at(x, y) modifierFlags:0 timestamp:0 windowNumber:window().windowNumber
                                         context:nil eventNumber:0 clickCount:0 pressure:0];
        NSView *v = [window().contentView.superview hitTest:at(x, y)];
        for (NSTrackingArea *a in v.window.contentView.superview.trackingAreas) if ([a.owner respondsToSelector:@selector(mouseMoved:)]) [(NSResponder *)a.owner mouseMoved:e];
        [v mouseMoved:e];
        fprintf(stderr, "hover %s cursor %s\n", NSStringFromClass(v.class).UTF8String, NSCursor.currentCursor == NSCursor.pointingHandCursor ? "hand" : "other");
    } else if ([what isEqual:@"back"]) {
        // Out of the person's way, behind every other window.
        [window() orderBack:nil];
    } else if ([what isEqual:@"no-browser"]) {
        swap(NSWorkspace.class, @selector(openURL:), @selector(driver_openURL:));
    } else if ([what isEqual:@"middle"]) {
        post_cg(CGEventCreateMouseEvent(NULL, kCGEventOtherMouseDown, CGPointZero, kCGMouseButtonCenter), x, y);
        post_cg(CGEventCreateMouseEvent(NULL, kCGEventOtherMouseUp, CGPointZero, kCGMouseButtonCenter), x, y);
    } else if ([what isEqual:@"menu"]) {
        // The menu a right click there would open, and with a third word, the item to choose from it.
        NSEvent *e = [NSEvent mouseEventWithType:NSEventTypeRightMouseDown location:at(x, y) modifierFlags:0 timestamp:0 windowNumber:window().windowNumber
                                         context:nil eventNumber:0 clickCount:1 pressure:1];
        // A view without a menu passes the click on to what it lies in.
        NSMenu *menu = nil;
        for (NSView *v = [window().contentView.superview hitTest:at(x, y)]; v && !menu; v = v.superview) menu = [v menuForEvent:e];
        [menu update];
        for (NSMenuItem *item in menu.itemArray) fprintf(stderr, "menu %s %s\n", item.title.UTF8String, item.enabled ? "" : "(off)");
        if (w.count > 3) [menu performActionForItemAtIndex:arg(3).intValue];
    } else if ([what isEqual:@"overflow"]) {
        for (NSToolbarItem *item in window().toolbar.items) {
            if (item.view != tab_control()) continue;
            fprintf(stderr, "overflow: in the bar %d, menu of %ld:", item.visible, (long)item.menuFormRepresentation.submenu.numberOfItems);
            for (NSMenuItem *i in item.menuFormRepresentation.submenu.itemArray) fprintf(stderr, " %s%s", i.title.UTF8String, i.state ? "*" : "");
            fprintf(stderr, "\n");
            if (w.count > 1) [item.menuFormRepresentation.submenu performActionForItemAtIndex:arg(1).intValue];
        }
    } else if ([what isEqual:@"resize"]) {
        resize(x);
    } else if ([what isEqual:@"no-pictures"]) {
        // Ends the picture page, so that only the canvas is measured.
        [web(1) _killWebContentProcessAndResetState];
    } else if ([what isEqual:@"front"]) {
        // Over the other windows, without taking the keyboard from the person.
        [window() orderFrontRegardless];
    } else if ([what isEqual:@"hits"]) {
        // From now on says who gets each press and each release.
        for (Class c in @[ NSApplication.class, NSWindow.class ]) {
            Method m = class_getInstanceMethod(c == NSWindow.class ? [window() class] : [NSApp class], @selector(sendEvent:));
            void (*was)(id, SEL, NSEvent *) = (void (*)(id, SEL, NSEvent *))method_getImplementation(m);
            class_replaceMethod(c == NSWindow.class ? [window() class] : [NSApp class], @selector(sendEvent:), imp_implementationWithBlock(^(id one, NSEvent *e) {
                if (e.type == NSEventTypeLeftMouseDown || e.type == NSEventTypeLeftMouseUp)
                    fprintf(stderr, "hit %s %s number %ld of window %ld in %ld, on %s\n", NSStringFromClass([one class]).UTF8String, e.type == NSEventTypeLeftMouseDown ? "down" : "up", (long)e.eventNumber, (long)e.windowNumber, (long)window().windowNumber,
                            NSStringFromClass([[window().contentView.superview hitTest:e.locationInWindow] class]).UTF8String);
                was(one, @selector(sendEvent:), e);
            }), method_getTypeEncoding(m));
        }
        for (NSString *name in @[ @"EaselSurface", @"EaselWebView" ]) for (NSString *method in @[ @"mouseDown:", @"mouseUp:" ]) {
            Class c = NSClassFromString(name);
            SEL sel = NSSelectorFromString(method);
            Method m = class_getInstanceMethod(c, sel);
            void (*was)(id, SEL, NSEvent *) = (void (*)(id, SEL, NSEvent *))method_getImplementation(m);
            class_replaceMethod(c, sel, imp_implementationWithBlock(^(NSView *view, NSEvent *e) {
                fprintf(stderr, "hit %s %s at %.0f %.0f clicks %ld there %d\n", name.UTF8String, method.UTF8String, e.locationInWindow.x, window().frame.size.height - e.locationInWindow.y, (long)e.clickCount, [[surface() valueForKey:@"pageIsThere"] boolValue]);
                was(view, sel, e);
            }), method_getTypeEncoding(m));
        }
    } else if ([what isEqual:@"find"] || [what isEqual:@"find-does"]) {
        // find <text> types it into the search. find-does moveDown: and the like is one of its keys.
        for (NSWindow *panel in NSApp.windows) {
            if (![NSStringFromClass(panel.class) isEqual:@"EaselSearch"] || !panel.visible) continue;
            NSTextField *field = [panel valueForKey:@"field"];
            if ([what isEqual:@"find"]) {
                field.stringValue = [line substringFromIndex:5];
                [(id<NSTextFieldDelegate>)panel controlTextDidChange:[NSNotification notificationWithName:@"" object:field]];
            } else [(id<NSControlTextEditingDelegate>)panel control:field textView:[NSTextView new] doCommandBySelector:NSSelectorFromString(arg(1))];
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 400 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                NSArray *found = [panel valueForKey:@"found"];
                NSMutableString *rows = [NSMutableString new];
                for (id one in [found subarrayWithRange:NSMakeRange(0, MIN(found.count, 6))]) [rows appendFormat:@" | %@ (%@)", [one valueForKey:@"title"], [one valueForKey:@"below"]];
                fprintf(stderr, "found %lu%s, row %ld, %s%s\n", found.count, [what isEqual:@"find"] && ![field.stringValue isEqual:[line substringFromIndex:5]] ? " (somebody else typed)" : "", (long)[[panel valueForKey:@"list"] selectedRow], panel.visible ? "open" : "away", rows.UTF8String);
            });
        }
    } else if ([what isEqual:@"project"]) {
        // project <id> <title of the item> [the new title]: from the menu a right click shows
        NSMenu *(*menu)(NSString *) = (NSMenu * (*)(NSString *))dlsym(RTLD_MAIN_ONLY, "project_menu");
        NSString *title = [arg(2) stringByReplacingOccurrencesOfString:@"_" withString:@" "];
        NSMenuItem *item = menu ? [menu(arg(1)) itemWithTitle:title] : nil;
        if (!item) { fprintf(stderr, "project: no %s\n", title.UTF8String); return; }
        [NSApp sendAction:item.action to:item.target from:item];
        NSString *name = [[w subarrayWithRange:NSMakeRange(MIN(3, w.count), w.count - MIN(3, w.count))] componentsJoinedByString:@" "];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            NSWindow *sheet = window().attachedSheet;
            NSMutableArray<NSView *> *all = [NSMutableArray arrayWithObjects:sheet.contentView, nil];
            for (NSUInteger i = 0; i < all.count; i++) {
                [all addObjectsFromArray:all[i].subviews];
                if ([all[i] isKindOfClass:NSTextField.class] && [(NSTextField *)all[i] isEditable]) [(NSTextField *)all[i] setStringValue:name];
            }
            if (sheet) [window() endSheet:sheet returnCode:NSAlertFirstButtonReturn];
            fprintf(stderr, "project %s%s\n", title.UTF8String, sheet ? ", asked" : "");
        });
    } else if ([what isEqual:@"widen"]) {
        // Holds the drawing thread for this many milliseconds between moving the page and handing the frame over. What only goes wrong there now does.
        Method m = class_getInstanceMethod([surface() class], NSSelectorFromString(@"moveGlassFrom:to:"));
        void (*move)(id, SEL, Eye, Eye) = (void (*)(id, SEL, Eye, Eye))method_getImplementation(m);
        const useconds_t wait = (useconds_t)(x * 1000);
        method_setImplementation(m, imp_implementationWithBlock(^(id view, Eye from, Eye to) {
            move(view, NSSelectorFromString(@"moveGlassFrom:to:"), from, to);
            static double slid;
            // A turn right after a slide is one in the middle of a movement.
            if (NSThread.isMainThread) fprintf(stderr, "turn %s\n", CACurrentMediaTime() - slid < 0.03 ? "in a movement" : "at rest");
            else { usleep(wait); slid = CACurrentMediaTime(); }
        }));
    } else if ([what isEqual:@"cover"]) {
        // The page draws as if it were on screen, wherever the window is.
        [web(0) _setWindowOcclusionDetectionEnabled:NO];
        [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidChangeOcclusionStateNotification object:window()];
    } else if ([what isEqual:@"pos"]) {
        [window() setFrameOrigin:NSMakePoint(x, y)];
    } else if ([what isEqual:@"choose"]) {
        // An item of the menu bar by its title: choose Pictures Only
        NSString *title = [line substringFromIndex:7];
        for (NSMenuItem *top in NSApp.mainMenu.itemArray) {
            NSInteger i = [top.submenu indexOfItemWithTitle:title];
            if (i < 0) continue;
            NSMenuItem *item = [top.submenu itemAtIndex:i];
            // Never the active app, so its window has to be asked by name.
            bool did = [window() tryToPerform:item.action with:item];
            fprintf(stderr, "chose %s%s\n", title.UTF8String, did ? "" : ", and nobody listened");
        }
    } else if ([what isEqual:@"js"] || [what isEqual:@"js2"]) {
        NSString *js = [line substringFromIndex:what.length + 1];
        [web([what isEqual:@"js2"]) evaluateJavaScript:js completionHandler:^(id r, NSError *e) {
            fprintf(stderr, "js %s\n", [(r ?: e.localizedDescription ?: @"null") description].UTF8String);
        }];
    } else if ([what isEqual:@"info"]) {
        NSView *cv = window().contentView;
        NSPoint mid = [cv convertPoint:NSMakePoint(NSMaxX(cv.bounds) - 60, 60) toView:nil];
        fprintf(stderr, "info hit %s visible %d occluded %d\n", NSStringFromClass([cv.superview hitTest:mid].class).UTF8String, window().visible,
                (window().occlusionState & NSWindowOcclusionStateVisible) == 0);
        fprintf(stderr, "info display %ld Hz at %.0fx\n", (long)window().screen.maximumFramesPerSecond, window().backingScaleFactor);
        fprintf(stderr, "info window %s active %d first %s page %s\n", NSStringFromRect(window().frame).UTF8String, NSApp.active,
                NSStringFromClass(window().firstResponder.class).UTF8String, NSStringFromRect([web(0) convertRect:web(0).bounds toView:nil]).UTF8String);
        fprintf(stderr, "info title %s | %s\n", window().title.UTF8String, window().subtitle.UTF8String);
        for (NSToolbarItem *item in window().toolbar.items) {
            if ([item.view isKindOfClass:NSSegmentedControl.class]) {
                NSSegmentedControl *c = (NSSegmentedControl *)item.view;
                NSMutableString *tabs = [NSMutableString new];
                for (NSInteger i = 0; i < c.segmentCount; i++) [tabs appendFormat:@" [%@ %.0f]%s", [c labelForSegment:i], [c widthForSegment:i], [c isSelectedForSegment:i] ? "*" : ""];
                fprintf(stderr, "info tabs%s shown %d at %s\n", tabs.UTF8String, item.visible, NSStringFromRect([c convertRect:c.bounds toView:nil]).UTF8String);
            }
        }
    } else if ([what isEqual:@"sections"]) {
        // How long the list takes to follow a canvas with this many sections in groups of 26, of which one is new.
        void (*tell)(const char *, size_t, const char *, size_t) = (void (*)(const char *, size_t, const char *, size_t))dlsym(RTLD_DEFAULT, "easel_sections");
        const char *project = arg(1).UTF8String;
        for (int round = 0; tell && round < 4; round++) {
            NSMutableString *text = [NSMutableString new];
            for (int i = 0; i < arg(2).intValue + round; i++) [text appendFormat:@"Group %02d\tComponent %d\t%d\n", (i * 7) % 40, i, round];
            double before = age();
            tell(project, strlen(project), text.UTF8String, strlen(text.UTF8String));
            [window().contentView layoutSubtreeIfNeeded];
            fprintf(stderr, "sections %d %.1f ms\n", arg(2).intValue + round, age() - before);
        }
    } else if ([what isEqual:@"type"]) {
        for (NSUInteger i = 1; i < w.count; i++) {
            for (NSUInteger c = 0; c < w[i].length; c++) key([w[i] substringWithRange:NSMakeRange(c, 1)], 0, 0);
            if (i + 1 < w.count) key(@" ", 49, 0);
        }
    } else if ([what isEqual:@"tree"]) {
        tree(window().contentView.superview, 0, arg(1).intValue);
    } else if ([what isEqual:@"pids"]) {
        WKWebView *any = web(0) ?: web(1);
        fprintf(stderr, "pids app %d canvas %d render %d gpu %d network %d\n", getpid(), web(0)._webProcessIdentifier, web(1)._webProcessIdentifier,
                [any respondsToSelector:@selector(_gpuProcessIdentifier)] ? any._gpuProcessIdentifier : 0,
                [any respondsToSelector:@selector(_networkProcessIdentifier)] ? any._networkProcessIdentifier : 0);
    } else if ([what isEqual:@"sheet"]) {
        // Presses the button with this title in the question that is open.
        NSMutableArray *all = [NSMutableArray arrayWithObject:window().attachedSheet.contentView ?: [NSView new]];
        for (NSUInteger i = 0; i < all.count; i++) {
            NSView *v = all[i];
            if ([v isKindOfClass:NSTextField.class] && ((NSTextField *)v).stringValue.length) fprintf(stderr, "sheet says %s\n", ((NSTextField *)v).stringValue.UTF8String);
            if ([v isKindOfClass:NSButton.class] && [((NSButton *)v).title isEqual:[line substringFromIndex:6]]) { [(NSButton *)v performClick:nil]; return; }
            [all addObjectsFromArray:v.subviews];
        }
        fprintf(stderr, "sheet: no such button\n");
    } else if ([what isEqual:@"quit"]) [NSApp terminate:nil];
}

static void time_launch(void) {
    static bool seen;
    WKWebView *page = web(0);
    if (window().visible && !seen) {
        seen = true;
        fprintf(stderr, "launch window %.0f ms\n", age());
    }
    if (page && !page.loading && page.URL && page.estimatedProgress >= 1) {
        fprintf(stderr, "launch page %.0f ms\n", age());
        return;
    }
    if (age() < 15000) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ time_launch(); });
}

// The screen that does not exist, from display.m.
static NSScreen *unseen(void) {
    for (NSScreen *screen in NSScreen.screens) if ([screen.localizedName isEqual:@"Easel tests"]) return screen;
    return nil;
}

// Puts a window on that screen before anything can show it. The picture page's own window is already out of sight.
static void hide_away(NSWindow *w) {
    NSScreen *screen = unseen();
    if (!screen) {
        fprintf(stderr, "no unseen screen, so nothing is shown\n");
        _exit(1);
    }
    if (!NSContainsRect(screen.frame, w.frame) && w.frame.origin.x > -20000) {
        // As large as on the MacBook, whatever size it had last, so runs can be compared.
        NSSize size = { 1512, 949 };
        [w setFrame:(NSRect){ screen.visibleFrame.origin, size } display:NO];
    }
}

static void before(Class class, SEL name, void (^first)(id)) {
    Method method = class_getInstanceMethod(class, name);
    if (!method) return;
    void (*was)(id, SEL, void *, NSInteger) = (void *)method_getImplementation(method);
    method_setImplementation(method, imp_implementationWithBlock(^(id me, void *a, NSInteger b) { first(me); was(me, name, a, b); }));
}

// A test copy is never seen: no icon in the Dock, never the active app, and only on the unseen screen.
static void stay_unseen(void) {
    for (NSString *name in @[@"orderFront:", @"makeKeyAndOrderFront:", @"orderFrontRegardless", @"orderBack:", @"orderWindow:relativeTo:"]) before(NSWindow.class, NSSelectorFromString(name), ^(id w) { hide_away(w); });
    // macOS moves windows to another screen when one is plugged in or wakes up.
    for (NSNotificationName name in @[NSApplicationDidChangeScreenParametersNotification, NSWindowDidMoveNotification, NSWindowDidChangeScreenNotification])
        [NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *n) {
            for (NSWindow *w in NSApp.windows) if (w.visible) hide_away(w);
        }];
    IMP nothing = imp_implementationWithBlock(^(id me) {});
    for (NSString *name in @[@"activate", @"activateIgnoringOtherApps:"]) {
        Method method = class_getInstanceMethod(NSApplication.class, NSSelectorFromString(name));
        if (method) method_setImplementation(method, nothing);
    }
    Method policy = class_getInstanceMethod(NSApplication.class, @selector(setActivationPolicy:));
    BOOL (*was)(id, SEL, NSInteger) = (void *)method_getImplementation(policy);
    method_setImplementation(policy, imp_implementationWithBlock(^BOOL(id me, NSInteger wanted) { return was(me, @selector(setActivationPolicy:), NSApplicationActivationPolicyAccessory); }));
}

__attribute__((constructor)) static void start(void) {
    const char *path = getenv("EASEL_DRIVE");
    if (!path) return;
    stay_unseen();
    fprintf(stderr, "launch code loaded %.0f ms\n", age());
    [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidUpdateNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
        static bool seen;
        if (seen) return;
        seen = true;
        fprintf(stderr, "launch first update %.0f ms\n", age());
    }];
    unsetenv("DYLD_INSERT_LIBRARIES");
    if (getenv("EASEL_DRIVE_TRACE")) {
        [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskAny handler:^NSEvent *(NSEvent *e) {
            fprintf(stderr, "event %s\n", e.description.UTF8String);
            return e;
        }];
    }
    mkfifo(path, 0600);
    int fd = open(path, O_RDWR | O_NONBLOCK);
    dispatch_source_t s = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, (uintptr_t)fd, 0, dispatch_get_main_queue());
    static dispatch_source_t keep;
    keep = s;
    (void)keep;
    dispatch_source_set_event_handler(s, ^{
        char buf[4096];
        ssize_t n = read(fd, buf, sizeof buf - 1);
        if (n <= 0) return;
        buf[n] = 0;
        for (NSString *line in [@(buf) componentsSeparatedByString:@"\n"]) if (line.length) run(line);
    });
    dispatch_resume(s);
    dispatch_async(dispatch_get_main_queue(), ^{ time_launch(); });
}
