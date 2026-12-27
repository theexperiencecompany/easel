// The view of the canvas. Fingers move it and a thread of its own draws it, in the display's rhythm.
#import "canvas.h"
#import <QuartzCore/QuartzCore.h>
#import <IOSurface/IOSurface.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <pthread.h>

static const double kMinZoom = 0.01, kMaxZoom = 4, kPadding = 80;
static const double kPinch = 1.5;     // A pinch zooms this much more than the fingers spread. From everything to one design is a long way for a hand.
static const double kWheelZoom = 0.01, kNotchFar = 12;
static const double kClickSlop = 4;   // A press that moves less than this is a click.
// A frame does not add up what the trackpad reported since the last one: some get two reports and some none, and a steady hand looks jerky.
// It asks where the fingers are at its own moment, a little in the past so there mostly is a report on both sides of it.
static const double kBehind = 0.012, kAhead = 0.014, kSpeedOver = 0.014, kStopped = 0.040;
static const double kGlide = 0.070, kGlideLeast = 0.15, kGlideFresh = 0.050, kGlideMost = 6;  // After a pinch the zoom runs on and slows down. In doublings a second.
static const double kNotch = 0.045;   // A mouse wheel moves in notches. Each is walked over about this long, or the canvas jumps.
static const double kFlight = 0.38;   // Going somewhere by name takes this long.
static const double kRest = 0.110;
static const double kNoPicture = 0.4;  // Asked for and not drawn by now, something is wrong.
enum { kMostRelinks = 5 };
static const double kPatience = 0.004;
enum { kReports = 32, kUntilShown = 3, kSheets = 3 };

typedef struct { double at, x, y, zoom; } Report;

static double clamp(double v, double low, double high) { return MIN(high, MAX(low, v)); }
static Camera zoom_at(Camera c, CGPoint p, double factor) {
    double zoom = clamp(c.zoom * factor, kMinZoom, kMaxZoom), change = zoom / c.zoom;
    return (Camera){p.x - (p.x - c.x) * change, p.y - (p.y - c.y) * change, zoom};
}
static bool same(Camera a, Camera b) { return a.x == b.x && a.y == b.y && a.zoom == b.zoom; }

// A picture of the canvas that Core Animation shows like any other.
@interface Sheet : NSObject {
    @public
    IOSurfaceRef surface;
    id<MTLTexture> texture;
}
@end
@implementation Sheet
- (void)dealloc { if (surface) CFRelease(surface); }
@end

// What WebKit and UIKit use to do something in the moment a transaction goes out.
enum { kBeforeLayout = 0, kAfterCommit = 2 };
@interface CATransaction (Phases)
+ (void)addCommitHandler:(void (^)(void))block forPhase:(int)phase;
@end

@interface EaselSurface () <CAMetalDisplayLinkDelegate>
@end

@implementation EaselSurface {
    os_unfair_lock _lock;  // Around everything the main thread and the drawing thread share.
    Camera _camera, _page, _drawn;  // Where it is, what the page is drawn for, and what was last put on screen.
    os_unfair_lock _sliding;        // Around putting the page somewhere.
    EaselScene *_scene;
    EaselPictures *_pictures;
    NSString *_ident;
    // The hand.
    Report _reports[kReports];
    int _count;
    Report _sum, _done;
    CGPoint _where;
    double _pinchedAt, _speed, _glideAt;
    Report _owed;  // What the wheel asked for and the camera did not do yet. `at` is when it last did some.
    // The flight.
    Camera _from, _to;
    double _leftAt;
    // The view.
    CGSize _size;
    double _scale;
    bool _dirty;
    // The drawing thread's own.
    EaselDrawing *_drawing;
    CAMetalDisplayLink *_link;
    CALayer *_layer, *_over;  // The view's own. Only the main thread may ask the view for it.
    NSMutableArray<Sheet *> *_sheets;
    int _after;  // Frames drawn the plain way since the last one that went with the page.
    CFRunLoopRef _loop;
    bool _watched;      // Someone looks soon whether a picture came.
    int _relinks;       // In a row, without a picture.
    uint64_t _frame;
    double _movedAt;
    bool _rested;
    // How it went.
    double _shownFor, _lastShown, _worst, _askedAt, _asked, _made, _chip;
    int _shown, _late, _frames;
    // The main thread's own.
    bool _turning;  // The page goes to `_turned` with the transaction that is open.
    bool _holds;    // It has `_sliding`.
    Camera _turned;
    CGPoint _pressed;
    double _travelled;
}

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    _lock = _sliding = OS_UNFAIR_LOCK_INIT;
    _camera = _page = (Camera){0, 0, 1};
    _scale = 2;
    self.wantsLayer = YES;
    self.layerContentsRedrawPolicy = NSViewLayerContentsRedrawNever;
    CAMetalLayer *m = (CAMetalLayer *)self.layer;
    _layer = m;
    _over = [CALayer layer];
    _over.hidden = YES;
    _over.actions = @{@"contents" : NSNull.null, @"bounds" : NSNull.null, @"position" : NSNull.null, @"hidden" : NSNull.null, @"contentsScale" : NSNull.null};
    _after = kUntilShown;
    _over.anchorPoint = CGPointZero;
    [m addSublayer:_over];
    _sheets = [NSMutableArray new];
    m.device = chip();
    m.pixelFormat = MTLPixelFormatBGRA8Unorm;
    m.framebufferOnly = YES;
    m.opaque = YES;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    m.colorspace = space;
    CGColorSpaceRelease(space);
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect options:NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect owner:self userInfo:nil]];
    NSThread *thread = [[NSThread alloc] initWithTarget:self selector:@selector(drawForever) object:nil];
    thread.name = @"easel.canvas";
    thread.qualityOfService = NSQualityOfServiceUserInteractive;
    [thread start];
    return self;
}

- (CALayer *)makeBackingLayer { return [CAMetalLayer layer]; }
- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)e { return YES; }
- (BOOL)isOpaque { return YES; }

- (void)setFrameSize:(NSSize)size {
    [super setFrameSize:size];
    [self measure];
}
- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];
    [self measure];
}
- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center removeObserver:self];
    if (!self.window) return;
    [self measure];
    [center addObserver:self selector:@selector(screenChanged) name:NSWindowDidChangeScreenNotification object:self.window];
    [center addObserver:self selector:@selector(screenChanged) name:NSApplicationDidChangeScreenParametersNotification object:nil];
    [center addObserver:self selector:@selector(wake) name:NSWindowDidChangeOcclusionStateNotification object:self.window];
}

- (void)screenChanged {
    [self measure];
    [self relink];
}

- (void)measure {
    double scale = self.window.backingScaleFactor ?: 2;
    CGSize size = {MAX(1, round(self.bounds.size.width * scale)), MAX(1, round(self.bounds.size.height * scale))};
    os_unfair_lock_lock(&_lock);
    _scale = scale;
    _size = size;
    os_unfair_lock_unlock(&_lock);
    CAMetalLayer *m = (CAMetalLayer *)self.layer;
    m.contentsScale = scale;
    m.drawableSize = size;
    _over.bounds = m.bounds;
    _over.contentsScale = scale;
    [self wake];
}

// ---- what is shown

- (Camera)camera {
    os_unfair_lock_lock(&_lock);
    Camera c = _camera;
    os_unfair_lock_unlock(&_lock);
    return c;
}

- (EaselScene *)scene { return _scene; }

- (bool)pageIsThere {
    os_unfair_lock_lock(&_lock);
    const bool there = same(_page, _camera);
    os_unfair_lock_unlock(&_lock);
    return there;
}

- (CGRect)open { return CGRectMake(self.covered.left, self.covered.top, self.bounds.size.width - self.covered.left, self.bounds.size.height - self.covered.top); }

// The camera that shows all of `r` in the part that nothing covers, never above full size.
- (Camera)fit:(CGRect)r {
    CGRect open = [self open];
    double zoom = clamp(MIN((open.size.width - kPadding * 2) / r.size.width, (open.size.height - kPadding * 2) / r.size.height), kMinZoom, 1);
    return (Camera){open.origin.x + (open.size.width - r.size.width * zoom) / 2 - r.origin.x * zoom, open.origin.y + (open.size.height - r.size.height * zoom) / 2 - r.origin.y * zoom, zoom};
}

- (bool)camera:(Camera)c sees:(EaselScene *)scene {
    CGRect view = CGRectMake(-c.x / c.zoom, -c.y / c.zoom, self.bounds.size.width / c.zoom, self.bounds.size.height / c.zoom);
    for (EaselDesign *d in scene->designs) if (CGRectIntersectsRect(d->rect, view)) return true;
    return false;
}

static NSString *remembered(NSString *ident) { return [@"camera/" stringByAppendingString:ident]; }

- (void)show:(EaselScene *)scene pictures:(EaselPictures *)pictures remembering:(NSString *)ident {
    if (!scene) { os_unfair_lock_lock(&_lock); _scene = nil; _pictures = nil; _drawing = nil; _ident = nil; os_unfair_lock_unlock(&_lock); return; }
    bool isNew = ![ident isEqualToString:_ident];
    Camera c = self.camera;
    if (isNew) {
        NSArray *saved = [NSUserDefaults.standardUserDefaults arrayForKey:remembered(ident)];
        c = saved.count == 3 ? (Camera){[saved[0] doubleValue], [saved[1] doubleValue], [saved[2] doubleValue]} : (Camera){0};
        // The canvas or the window may have changed since, and a camera on nothing looks like an empty project.
        if (c.zoom <= 0 || ![self camera:c sees:scene]) c = [self fit:scene->bounds];
    } else if (_scene != scene) {
        // When things move, what the person is looking at stays where it is.
        CGPoint middle = {(self.bounds.size.width / 2 - c.x) / c.zoom, (self.bounds.size.height / 2 - c.y) / c.zoom};
        EaselDesign *nearest = nil;
        double least = INFINITY;
        for (EaselDesign *d in _scene->designs) {
            double far = hypot(CGRectGetMidX(d->rect) - middle.x, CGRectGetMidY(d->rect) - middle.y);
            if (far < least) { least = far; nearest = d; }
        }
        EaselDesign *now = [scene designNamed:nearest ? nearest->name : nil];
        if (now) { c.x -= (now->rect.origin.x - nearest->rect.origin.x) * c.zoom; c.y -= (now->rect.origin.y - nearest->rect.origin.y) * c.zoom; }
    }
    os_unfair_lock_lock(&_lock);
    if (_pictures != pictures) _drawing = nil;
    _scene = scene;
    _pictures = pictures;
    if (isNew) { _leftAt = 0; _owed = (Report){0}; _speed = 0; _count = 0; _done = _sum; }
    if (!same(c, _camera)) { _camera = c; _rested = false; }
    os_unfair_lock_unlock(&_lock);
    _ident = [ident copy];
    [self wake];
}

- (void)choose:(NSString *)name {
    if (!_scene) return;
    os_unfair_lock_lock(&g_pictures);  // What the drawing thread holds while it goes through the designs.
    const bool same = name == _scene->focused || [name isEqualToString:_scene->focused];
    if (!same) _scene->focused = [name copy];
    os_unfair_lock_unlock(&g_pictures);
    if (!same) [self wake];
}

- (void)sayWhere {
    os_unfair_lock_lock(&_lock);
    _rested = false;
    os_unfair_lock_unlock(&_lock);
    [self wake];
}

- (void)goTo:(CGRect)rect { [self flyTo:[self fit:rect]]; }

- (void)flyTo:(Camera)to {
    os_unfair_lock_lock(&_lock);
    _from = _camera;
    _to = to;
    _leftAt = CACurrentMediaTime();
    _owed = (Report){0};
    _speed = 0;
    os_unfair_lock_unlock(&_lock);
    [self wake];
}

- (void)zoomBy:(double)factor {
    CGRect open = [self open];
    CGPoint middle = {CGRectGetMidX(open), CGRectGetMidY(open)};
    Camera c = self.camera;
    [self flyTo:zoom_at(c, middle, factor > 0 ? factor : 1 / c.zoom)];
}

// Called while WebKit changes the page's layers. The slide has to go with that, in the main thread's transaction, and until it is
// on screen the drawing thread must not slide the page: it would do so for a place the page is not at yet.
// Nothing may wait here: Core Animation is in the middle of a change and holds a lock that the drawing thread needs to finish
// its frame. So it is done just before the transaction goes out, and even then neither waits for the other without an end:
// the drawing thread leaves out a frame, and this gives up after a few milliseconds. At worst one frame is a little off.
- (void)pageTurnsTo:(Camera)camera {
    _turned = camera;
    if (_turning) return;
    if (![CATransaction respondsToSelector:@selector(addCommitHandler:forPhase:)]) return [self pageIsAt:camera];
    _turning = true;
    [CATransaction addCommitHandler:^{
        const double most = CACurrentMediaTime() + kPatience;
        while (!(self->_holds = os_unfair_lock_trylock(&self->_sliding)) && CACurrentMediaTime() < most) usleep(100);
        os_unfair_lock_lock(&self->_lock);
        self->_page = self->_turned;
        const Camera now = self->_drawn;
        os_unfair_lock_unlock(&self->_lock);
        [self moveGlassFrom:self->_turned to:now];
    } forPhase:kBeforeLayout];
    [CATransaction addCommitHandler:^{
        self->_turning = false;
        if (self->_holds) os_unfair_lock_unlock(&self->_sliding);
        self->_holds = false;
    } forPhase:kAfterCommit];
}

- (void)pageIsAt:(Camera)camera {
    os_unfair_lock_lock(&_lock);
    _page = camera;
    os_unfair_lock_unlock(&_lock);
    [self moveGlassFrom:camera to:self.camera];
}

// The page over the canvas was drawn for one camera, and is slid and scaled to where another one is.
- (void)moveGlassFrom:(Camera)from to:(Camera)to {
    CALayer *glass = self.glass;
    if (!glass) return;
    double by = to.zoom / from.zoom, x = to.x - from.x * by, y = to.y - from.y * by;
    // The layer scales around its anchor, which AppKit puts in a corner for some views and in the middle for others.
    const CGPoint a = {glass.anchorPoint.x * glass.bounds.size.width, glass.anchorPoint.y * glass.bounds.size.height};
    CATransform3D t = CATransform3DMakeAffineTransform(CGAffineTransformMake(by, 0, 0, by, x + (by - 1) * a.x, y + (by - 1) * a.y));
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    glass.sublayerTransform = same(from, to) || !self.slides ? CATransform3DIdentity : t;
    [CATransaction commit];
}

// ---- the hand

- (void)reportAt:(double)at x:(double)x y:(double)y zoom:(double)zoom where:(CGPoint)where {
    [self.owner moved];
    os_unfair_lock_lock(&_lock);
    _leftAt = 0;
    // After a pause it starts from here.
    if (!_count || at - _reports[_count - 1].at > kStopped) { _count = 0; _reports[_count++] = (Report){at - 0.008, _sum.x, _sum.y, _sum.zoom}; }
    _sum = (Report){at, _sum.x + x, _sum.y + y, _sum.zoom + zoom};
    if (at - _reports[_count - 1].at < 0.0005) _reports[_count - 1] = (Report){_reports[_count - 1].at, _sum.x, _sum.y, _sum.zoom};
    else {
        if (_count == kReports) memmove(_reports, _reports + 1, sizeof *_reports * (size_t)--_count);
        _reports[_count++] = _sum;
    }
    _where = where;
    os_unfair_lock_unlock(&_lock);
    [self wake];
}

static Report between(Report a, Report b, double at) {
    double s = (at - a.at) / (b.at - a.at);
    return (Report){at, a.x + (b.x - a.x) * s, a.y + (b.y - a.y) * s, a.zoom + (b.zoom - a.zoom) * s};
}

// Where the hand is at this moment, in all it has moved.
- (Report)handAt:(double)time over:(bool *)over {
    *over = !_count || time - _reports[_count - 1].at > kStopped;
    if (*over) return _sum;
    Report last = _reports[_count - 1];
    int next = 0;
    while (next < _count && _reports[next].at < time) next++;
    if (next == 0) return _reports[0];
    if (next < _count) return between(_reports[next - 1], _reports[next], time);
    // The next one is late. Two that came close together say little about the speed, so it is taken over a longer while.
    int from = _count - 1;
    while (from > 0 && last.at - _reports[from].at < kSpeedOver) from--;
    return last.at - _reports[from].at < kSpeedOver ? last : between(_reports[from], last, MIN(time, last.at + kAhead));
}

- (CGPoint)pointOf:(NSEvent *)e { return [self convertPoint:e.locationInWindow fromView:nil]; }

- (void)scrollWheel:(NSEvent *)e {
    const bool zooms = e.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl);
    if (!e.hasPreciseScrollingDeltas) return [self notchX:zooms ? 0 : e.scrollingDeltaX * kNotchFar y:zooms ? 0 : e.scrollingDeltaY * kNotchFar zoom:zooms ? e.scrollingDeltaY * kNotchFar * kWheelZoom * M_LOG2E : 0 where:[self pointOf:e]];
    if (zooms) return [self reportAt:e.timestamp x:0 y:0 zoom:e.scrollingDeltaY * kWheelZoom * M_LOG2E where:[self pointOf:e]];
    [self stopGlide];
    [self reportAt:e.timestamp x:e.scrollingDeltaX y:e.scrollingDeltaY zoom:0 where:[self pointOf:e]];
}

- (void)notchX:(double)x y:(double)y zoom:(double)zoom where:(CGPoint)where {
    [self.owner moved];
    os_unfair_lock_lock(&_lock);
    _leftAt = 0;
    _owed = (Report){_owed.at, _owed.x + x, _owed.y + y, _owed.zoom + zoom};
    _where = where;
    os_unfair_lock_unlock(&_lock);
    [self wake];
}

- (void)magnifyWithEvent:(NSEvent *)e {
    const double by = log2(MAX(0.05, 1 + e.magnification)) * kPinch;
    os_unfair_lock_lock(&_lock);
    if (e.phase == NSEventPhaseBegan) _speed = 0;
    // Smoothed, because the steps of a trackpad are uneven.
    else if (e.timestamp > _pinchedAt && by != 0) _speed = clamp(_speed * 0.6 + by / MAX(0.004, e.timestamp - _pinchedAt) * 0.4, -kGlideMost, kGlideMost);
    double before = _pinchedAt;
    if (by != 0 || e.phase == NSEventPhaseBegan) _pinchedAt = e.timestamp;
    _glideAt = 0;
    if (e.phase == NSEventPhaseEnded && e.timestamp - before < kGlideFresh && fabs(_speed) > kGlideLeast) _glideAt = -1;
    os_unfair_lock_unlock(&_lock);
    if (by != 0) [self reportAt:e.timestamp x:0 y:0 zoom:by where:[self pointOf:e]];
    [self wake];
}

- (void)smartMagnifyWithEvent:(NSEvent *)e {
    EaselDesign *d = [_scene designAt:[self pointOf:e] camera:self.camera];
    [self goTo:d ? d->rect : _scene->bounds];
}

- (void)stopGlide {
    os_unfair_lock_lock(&_lock);
    _glideAt = 0;
    _speed = 0;
    os_unfair_lock_unlock(&_lock);
}

- (void)mouseDown:(NSEvent *)e {
    [self.window makeFirstResponder:self];
    [self stopGlide];
    _pressed = [self pointOf:e];
    _travelled = 0;
}

- (void)mouseDragged:(NSEvent *)e {
    _travelled += fabs(e.deltaX) + fabs(e.deltaY);
    if (_travelled > kClickSlop) [self reportAt:e.timestamp x:e.deltaX y:e.deltaY zoom:0 where:CGPointZero];
}

- (void)mouseUp:(NSEvent *)e {
    if (_travelled > kClickSlop) return;
    EaselDesign *d = [_scene designAt:_pressed camera:self.camera];
    if (e.clickCount == 2 && d) return [self goTo:d->rect];
    if (e.clickCount != 1) return;
    // At once. The page says the same a moment later.
    [self choose:d ? d->name : nil];
    [self.owner picked:d ? d->name : nil];
}

- (void)otherMouseDown:(NSEvent *)e { _travelled = 0; }
- (void)otherMouseDragged:(NSEvent *)e { [self mouseDragged:e]; }

- (void)mouseMoved:(NSEvent *)e { [([_scene designAt:[self pointOf:e] camera:self.camera] ? NSCursor.pointingHandCursor : NSCursor.arrowCursor) set]; }
- (void)mouseExited:(NSEvent *)e { [NSCursor.arrowCursor set]; }
- (void)cursorUpdate:(NSEvent *)e { [self mouseMoved:e]; }

- (void)keyDown:(NSEvent *)e {
    if (e.keyCode == 53) return [self.owner picked:nil];  // Escape.
    // Shift with 1 or 2, as in other canvases. Not in the menu: there they would take them from whoever types.
    const bool shift = (e.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask) == NSEventModifierFlagShift;
    if (shift && e.keyCode == 18) return (void)[NSApp sendAction:@selector(showAll:) to:nil from:self];
    if (shift && e.keyCode == 19) return (void)[NSApp sendAction:@selector(showChosen:) to:nil from:self];
    [super keyDown:e];
}

// ---- drawing

- (void)wake {
    os_unfair_lock_lock(&_lock);
    _dirty = true;
    CFRunLoopRef loop = _loop;
    const bool watched = _watched;
    const uint64_t frame = _frame;
    _watched = true;
    os_unfair_lock_unlock(&_lock);
    if (!watched) later(kNoPicture, ^{ [self seeThatItDrewSince:frame]; });
    if (!loop) return;
    CFRunLoopPerformBlock(loop, kCFRunLoopDefaultMode, ^{ if (self->_link.paused) self->_link.paused = NO; });
    CFRunLoopWakeUp(loop);
}

// A link belongs to the display it was made on, and never calls again once that one is gone. Only the drawing thread calls this.
- (void)link {
    [_link invalidate];
    _link = [[CAMetalDisplayLink alloc] initWithMetalLayer:(CAMetalLayer *)_layer];
    _link.preferredFrameRateRange = CAFrameRateRangeMake(60, 120, 120);
    _link.preferredFrameLatency = 1;
    _link.delegate = self;
    [_link addToRunLoop:NSRunLoop.currentRunLoop forMode:NSDefaultRunLoopMode];
}

- (void)relink {
    os_unfair_lock_lock(&_lock);
    CFRunLoopRef loop = _loop;
    os_unfair_lock_unlock(&_lock);
    if (loop) CFRunLoopPerformBlock(loop, kCFRunLoopDefaultMode, ^{ [self link]; });
    [self wake];
}

// Nobody calls the drawing thread while the window is covered, and sometimes when they should.
// The page waits for the camera to rest before it takes a click, so it hears where that is all the same.
- (void)seeThatItDrewSince:(uint64_t)frame {
    os_unfair_lock_lock(&_lock);
    _watched = false;
    const bool stuck = _dirty && _frame == frame && _scene;
    if (!stuck) _relinks = 0;
    // A flight nobody sees is over at once.
    else if (_leftAt) { _camera = _to; _leftAt = 0; _rested = true; }
    const Camera camera = _camera;
    os_unfair_lock_unlock(&_lock);
    if (!stuck) return;
    [self restAt:camera];
    if (!(self.window.occlusionState & NSWindowOcclusionStateVisible) || _relinks == kMostRelinks) return;
    _relinks++;
    note([NSString stringWithFormat:@"the canvas asked for a picture and none came, so it starts its display link again (%d)", _relinks]);
    [self relink];
}

- (void)drawForever {
    mach_timebase_info_data_t base;
    mach_timebase_info(&base);
    const double ms = 1e6 * base.denom / base.numer;
    // As audio does it: this much of every frame is ours, however busy the Mac is.
    thread_time_constraint_policy_data_t ours = {.period = (uint32_t)(8.33 * ms), .computation = (uint32_t)(2 * ms), .constraint = (uint32_t)(6 * ms), .preemptible = 1};
    thread_policy_set(mach_thread_self(), THREAD_TIME_CONSTRAINT_POLICY, (thread_policy_t)&ours, THREAD_TIME_CONSTRAINT_POLICY_COUNT);
    [self link];
    os_unfair_lock_lock(&_lock);
    _loop = CFRunLoopGetCurrent();
    os_unfair_lock_unlock(&_lock);
    while (true) @autoreleasepool { [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:NSDate.distantFuture]; }
}

// Takes the camera to where it is at this moment. Whether it still moves.
- (bool)step:(double)at {
    const Camera before = _camera;
    bool over;
    Report hand = [self handAt:at - kBehind over:&over];
    double zoom = hand.zoom - _done.zoom;
    _camera.x += hand.x - _done.x;
    _camera.y += hand.y - _done.y;
    if (zoom != 0) _camera = zoom_at(_camera, _where, exp2(zoom));
    _done = hand;
    bool moves = !over;
    if (_owed.x != 0 || _owed.y != 0 || _owed.zoom != 0) {
        const double passed = _owed.at ? clamp(at - _owed.at, 0, 0.032) : 0.008;
        // The last bit at once, or it would crawl.
        const double part = fabs(_owed.x) + fabs(_owed.y) + fabs(_owed.zoom) * 100 < 0.5 ? 1 : 1 - exp(-passed / kNotch);
        _camera.x += _owed.x * part;
        _camera.y += _owed.y * part;
        if (_owed.zoom != 0) _camera = zoom_at(_camera, _where, exp2(_owed.zoom * part));
        _owed = part == 1 ? (Report){0} : (Report){at, _owed.x * (1 - part), _owed.y * (1 - part), _owed.zoom * (1 - part)};
        moves = true;
    }
    if (_glideAt != 0) {
        const double passed = _glideAt < 0 ? 0 : clamp(at - _glideAt, 0, 0.032);
        _glideAt = at;
        _camera = zoom_at(_camera, _where, exp2(_speed * passed));
        _speed *= exp(-passed / kGlide);
        if (fabs(_speed) < kGlideLeast) _glideAt = 0;
        moves = true;
    }
    if (_leftAt) {
        double s = clamp((at - _leftAt) / kFlight, 0, 1), eased = 1 - pow(1 - s, 3);
        // The middle of the window travels straight while the zoom doubles evenly.
        CGPoint m = {self->_size.width / _scale / 2, self->_size.height / _scale / 2};
        double z = exp2(log2(_from.zoom) + (log2(_to.zoom) - log2(_from.zoom)) * eased);
        double t = fabs(_to.zoom - _from.zoom) < 1e-9 ? eased : (1 / _from.zoom - 1 / z) / (1 / _from.zoom - 1 / _to.zoom);
        double fx = (m.x - _from.x) / _from.zoom, fy = (m.y - _from.y) / _from.zoom, tx = (m.x - _to.x) / _to.zoom, ty = (m.y - _to.y) / _to.zoom;
        _camera = s >= 1 ? _to : (Camera){m.x - (fx + (tx - fx) * t) * z, m.y - (fy + (ty - fy) * t) * z, z};
        if (s >= 1) _leftAt = 0;
        moves = true;
    }
    return moves || !same(before, _camera);
}

- (Sheet *)freeSheet:(CGSize)size {
    if (_sheets.count && (_sheets[0]->texture.width != size.width || _sheets[0]->texture.height != size.height)) [_sheets removeAllObjects];
    for (NSUInteger i = 0; i < _sheets.count; i++) {
        Sheet *next = _sheets[i];
        if (IOSurfaceIsInUse(next->surface) && !(i == 0 && _sheets.count == kSheets)) continue;
        // To the back, so the one shown longest ago comes first.
        [_sheets removeObjectAtIndex:i];
        [_sheets addObject:next];
        return next;
    }
    Sheet *s = [Sheet new];
    s->surface = IOSurfaceCreate((__bridge CFDictionaryRef)@{(id)kIOSurfaceWidth : @(size.width), (id)kIOSurfaceHeight : @(size.height), (id)kIOSurfaceBytesPerElement : @4, (id)kIOSurfacePixelFormat : @((uint32_t)'BGRA')});
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CFTypeRef list = CGColorSpaceCopyPropertyList(space);
    IOSurfaceSetValue(s->surface, kIOSurfaceColorSpace, list);
    CFRelease(list);
    CGColorSpaceRelease(space);
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm width:(NSUInteger)size.width height:(NSUInteger)size.height mipmapped:NO];
    d.usage = MTLTextureUsageRenderTarget;
    s->texture = [chip() newTextureWithDescriptor:d iosurface:s->surface plane:0];
    [_sheets addObject:s];
    return s;
}

- (void)metalDisplayLink:(CAMetalDisplayLink *)link needsUpdate:(CAMetalDisplayLinkUpdate *)update {
    const double at = update.targetPresentationTimestamp, began = CACurrentMediaTime();
    id<CAMetalDrawable> drawable = update.drawable;
    os_unfair_lock_lock(&_lock);
    const bool moves = [self step:at];
    const bool leaves = moves && _rested;
    if (moves) { _movedAt = at; _rested = false; }
    const bool moving = at - _movedAt < kRest;
    const Camera camera = _camera;
    if (!self.slides) _drawn = camera;
    EaselScene *scene = _scene;
    if (!_drawing && _pictures) {
        _drawing = [[EaselDrawing alloc] initWithPictures:_pictures];
        NSColor *g = [ground() colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
        _drawing.ground = MTLClearColorMake(g.redComponent, g.greenComponent, g.blueComponent, 1);
    }
    EaselDrawing *drawing = _drawing;
    const Look look = {{drawable.texture.width, drawable.texture.height}, _scale, moving, !moving, false, ++_frame};
    const bool dirty = _dirty, rests = !moving && !_rested;
    _dirty = false;
    if (rests) _rested = true;
    os_unfair_lock_unlock(&_lock);

    if (!scene || !drawing) { link.paused = YES; return; }
    id<MTLCommandBuffer> commands = [chip_queue() commandBuffer];
    // The canvas and the page over it get to the screen by different ways, and a design in use would trail two frames behind its place.
    // So then the canvas is a picture that goes in one transaction with where the page is. Back only at rest, where the change cannot be seen.
    const bool together = self.slides || (_after < kUntilShown && moving);
    if (together) _after = 0;
    else if (_after < kUntilShown) _after++;
    Sheet *sheet = together ? [self freeSheet:look.size] : nil;
    const bool more = [drawing draw:scene camera:camera look:look into:sheet ? sheet->texture : drawable.texture with:commands];
    if (moves) [self watch:sheet ? nil : drawable commands:commands follows:_askedAt != 0];
    bool leftOut = false;
    if (sheet) {
        [commands commit];
        [commands waitUntilCompleted];
        leftOut = !os_unfair_lock_trylock(&_sliding);
    }
    if (sheet && !leftOut) {
        os_unfair_lock_lock(&_lock);
        const Camera page = _page;
        _drawn = camera;
        os_unfair_lock_unlock(&_lock);
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        _over.contents = (__bridge id)sheet->surface;
        _over.hidden = NO;
        [self moveGlassFrom:page to:camera];
        [CATransaction commit];
        os_unfair_lock_unlock(&_sliding);
    } else if (!sheet) {
        [commands presentDrawable:drawable];
        [commands commit];
        // The layer below has the same picture by now.
        if (_after == kUntilShown && _sheets.count) {
            _over.hidden = YES;
            _over.contents = nil;
            [_sheets removeAllObjects];
        }
    }
    if (leaves && self.slides) dispatch_async(dispatch_get_main_queue(), ^{ [self.owner leaves]; });
    os_unfair_lock_lock(&_lock);
    if (moves) {
        if (_askedAt) _asked = MAX(_asked, began - _askedAt);
        _made = MAX(_made, CACurrentMediaTime() - began);
        _frames++;
    }
    _askedAt = moves ? began : 0;
    os_unfair_lock_unlock(&_lock);
    if (rests) dispatch_async(dispatch_get_main_queue(), ^{ [self restAt:camera]; });
    // Asleep until something happens. The last picture stays.
    if (!moving && !dirty && !more && !rests && !leftOut && (together || _after == kUntilShown)) link.paused = YES;
}

- (void)restAt:(Camera)camera {
    if (!same(camera, self.camera)) return;
    if (_ident) [NSUserDefaults.standardUserDefaults setObject:@[ @(camera.x), @(camera.y), @(camera.zoom) ] forKey:remembered(_ident)];
    os_unfair_lock_lock(&_lock);
    Smoothness how = {_shownFor > 0 ? _shown / _shownFor : 0, _worst * 1000, _late, _frames, _asked * 1000, _made * 1000, _chip * 1000};
    _shown = _late = _frames = 0;
    _shownFor = _lastShown = _worst = _asked = _made = _chip = 0;
    os_unfair_lock_unlock(&_lock);
    if (how.frames > 9) [self.owner measured:how];
    [self.owner rested:camera];
}

// Notes when a picture really was on screen, which is what a person sees, and no page can tell.
- (void)watch:(id<CAMetalDrawable>)drawable commands:(id<MTLCommandBuffer>)commands follows:(bool)follows {
    [commands addCompletedHandler:^(id<MTLCommandBuffer> c) {
        os_unfair_lock_lock(&self->_lock);
        self->_chip = MAX(self->_chip, c.GPUEndTime - c.GPUStartTime);
        os_unfair_lock_unlock(&self->_lock);
    }];
    const double usual = 1.0 / (self.window.screen.maximumFramesPerSecond ?: 60);
    [drawable addPresentedHandler:^(id<MTLDrawable> d) {
        const double at = d.presentedTime;
        if (at <= 0) return;
        os_unfair_lock_lock(&self->_lock);
        // The time between two movements is a hand that rests, not a late picture.
        if (follows && self->_lastShown > 0) {
            const double gap = at - self->_lastShown;
            self->_worst = MAX(self->_worst, gap);
            if (gap > usual * 1.5) self->_late++;
            self->_shownFor += gap;
            self->_shown++;
        }
        self->_lastShown = at;
        os_unfair_lock_unlock(&self->_lock);
    }];
}
@end
