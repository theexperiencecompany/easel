// The web views: the canvas in a tab, and the hidden page that draws designs for pictures.
#import "canvas.h"
#import <QuartzCore/QuartzCore.h>
#include <libproc.h>

static const NSTimeInterval kFirstRetry = 0.1, kLastRetry = 5;
// While Home is on screen the canvas gives its page back after this. It comes back in a moment, where it was.
static const NSTimeInterval kDropAfter = 30;
// How long after its last message the picture page starts over, to give back what the designs left.
// The server gives up on a job after 40 s, so none can still be under way by then.
static const NSTimeInterval kFreshAfter = 60;
// How long after its last message the picture page may sleep again.
static const NSTimeInterval kRestAfter = 5;
// A design can loop for ever and take its page along. How often a page is asked whether it still
// answers, and how long it may take before it is started over.
static const NSTimeInterval kAskEvery = 2, kRenderPatience = 6, kCanvasPatience = 10;
// One component can take gigabytes within seconds. How often the memory of the picture page is looked
// at while it works, and the most it may have.
static const NSTimeInterval kWeighEvery = 0.25;
static const double kMostMegabytes = 900;
static const NSTimeInterval kSlimAfter = 15;  // The canvas page with no design in use starts over after this long,
static const NSTimeInterval kCollectAfter = 4, kUntouched = 2;
static const double kSlimFrom = 140;          // when it holds more megabytes than this. New it has about 60.
static const NSSize kRenderSize = {1440, 900};
static const CGFloat kShotScale = 2;  // Unless the page asks for less.
// Pictures wait while the person moves the canvas, which halves its frames otherwise: until it has
// been still for a moment, but never so long that the server gives up on them.
static const NSTimeInterval kStill = 0.3, kLongestWait = 15;

void later(NSTimeInterval seconds, dispatch_block_t block) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)), dispatch_get_main_queue(), block);
}

static bool is_local(NSURL *url) {
    NSString *host = url.host.lowercaseString;
    return [host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"] || [host isEqualToString:@"::1"];
}

static bool is_web(NSURL *url) { return [@[ @"http", @"https", @"mailto" ] containsObject:url.scheme.lowercaseString ?: @""]; }

@interface WKWebView (EaselPrivate)
- (void)_doAfterNextPresentationUpdate:(void (^)(void))block;
- (void)_setOverrideDeviceScaleFactor:(CGFloat)scale;
- (void)_setWindowOcclusionDetectionEnabled:(BOOL)on;
- (void)_killWebContentProcessAndResetState;
@property (nonatomic, readonly) pid_t _webProcessIdentifier;
@end

@interface WKPreferences (EaselPrivate)
- (void)_setAllowsPictureInPictureMediaPlayback:(BOOL)on;
+ (NSArray *)_features;
- (void)_setEnabled:(BOOL)on forFeature:(id)feature;
@end

// What the page's process holds, or 0 when that cannot be told.
double megabytes_of(WKWebView *view) {
    struct rusage_info_v4 use;
    pid_t pid = [view respondsToSelector:@selector(_webProcessIdentifier)] ? view._webProcessIdentifier : 0;
    if (pid <= 0 || proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&use) != 0) return 0;
    return use.ri_phys_footprint / 1048576.0;
}

// WebKit draws pages at about 60 frames a second whatever the display can do, unless told not to.
static void draw_at_full_speed(WKPreferences *preferences) {
    if (![WKPreferences respondsToSelector:@selector(_features)] || ![preferences respondsToSelector:@selector(_setEnabled:forFeature:)]) return;
    for (id feature in [WKPreferences _features]) {
        if ([[feature valueForKey:@"key"] isEqual:@"PreferPageRenderingUpdatesNear60FPSEnabled"]) [preferences _setEnabled:NO forFeature:feature];
    }
}

// A design must not swallow the app's own shortcuts, so the menu bar is asked first.
@interface WKProcessPool (Collect)
- (void)_garbageCollectJavaScriptObjectsForTesting;
@end

@interface EaselWebView : WKWebView
@property (nonatomic, weak) EaselSurface *surface;  // The canvas below, which gets what two fingers do.
@property (nonatomic) BOOL keeps;                   // The page covers the canvas, and two fingers are for it.
@property (nonatomic) NSEdgeInsets room;            // How far what lies under the pointer can still scroll, each way.
@end

// When the person last moved the canvas, by the clock that stops while the Mac sleeps.
static NSTimeInterval g_moved;

static const NSTimeInterval kStillMoving = 0.3;  // So soon after the last movement of the canvas the next one is meant for it too.
static const double kReadable = 0.45;            // In a design smaller than this nobody wants to scroll a list.
static const double kTurnsAway = 16;             // A hand that goes this far where the design cannot scroll wants to move the canvas.

// Two fingers on a design in use may mean the design or the canvas. How they start decides, and holds until they are lifted.
@implementation EaselWebView {
    enum { kOpen, kDesign, kCanvas } _for;
    double _away;
}

- (bool)roomFor:(NSEvent *)e {
    const double x = e.scrollingDeltaX, y = e.scrollingDeltaY;
    return fabs(y) >= fabs(x) ? (y > 0 ? self.room.top : self.room.bottom) >= 1 : (x > 0 ? self.room.left : self.room.right) >= 1;
}

- (void)scrollWheel:(NSEvent *)e {
    if (!self.surface || self.keeps) return [super scrollWheel:e];
    const bool still = e.scrollingDeltaX == 0 && e.scrollingDeltaY == 0, wheel = e.phase == NSEventPhaseNone && e.momentumPhase == NSEventPhaseNone;
    if (e.phase == NSEventPhaseBegan || e.phase == NSEventPhaseMayBegin || wheel) { _for = kOpen; _away = 0; }
    if (e.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)) _for = kCanvas;
    if (_for == kOpen && !still) _for = CACurrentMediaTime() - g_moved > kStillMoving && self.surface.camera.zoom >= kReadable && [self roomFor:e] ? kDesign : kCanvas;
    if (_for == kDesign && e.phase == NSEventPhaseChanged) {
        _away = [self roomFor:e] ? 0 : _away + hypot(e.scrollingDeltaX, e.scrollingDeltaY);
        if (_away > kTurnsAway) _for = kCanvas;
    }
    if (_for == kCanvas) return [self.surface scrollWheel:e];
    [super scrollWheel:e];
}
- (void)magnifyWithEvent:(NSEvent *)e {
    if (self.keeps) return;
    if (self.surface) return [self.surface magnifyWithEvent:e];
    [super magnifyWithEvent:e];
}
- (void)smartMagnifyWithEvent:(NSEvent *)e {
    if (self.keeps) return;
    if (self.surface) return [self.surface smartMagnifyWithEvent:e];
    [super smartMagnifyWithEvent:e];
}
- (BOOL)performKeyEquivalent:(NSEvent *)e { return [NSApp.mainMenu performKeyEquivalent:e] || [super performKeyEquivalent:e]; }
@end

@interface EaselCanvas (Page)
- (void)hear:(NSDictionary *)message;
- (void)pageIsNew;
@end

@interface EaselPage () <WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler>
@property (nonatomic, readwrite) WKWebView *view;
@property (nonatomic) NSURL *url;
@property (nonatomic) BOOL loaded, dropped;
@property (nonatomic, weak) EaselCanvas *canvas;  // For the page that lies over it.
@property (nonatomic) NSString *covered;  // Says how much of the page lies under the sidebar and the toolbar.
@property (nonatomic) NSTimeInterval wait;
@property (nonatomic) CGFloat scale;  // What it paints at, when that is not the display's own.
@property (nonatomic) NSUInteger jobs;
@property (nonatomic) NSTimer *asking;
@property (nonatomic) NSTimeInterval asked;  // When the question that is still open was put, or 0.
@property (nonatomic) NSTimer *weighing;
@property (nonatomic) id<NSObject> awake;  // Held while the picture page works, or macOS puts an app in the background to sleep.
@end

@implementation EaselPage

- (instancetype)initWithPath:(NSString *)path sleeps:(BOOL)sleeps {
    self = [super init];
    _url = [NSURL URLWithString:[g_base stringByAppendingString:path]];
    WKWebViewConfiguration *conf = [WKWebViewConfiguration new];
    [conf.userContentController addScriptMessageHandler:self name:@"easel"];
    [conf.preferences setValue:@YES forKey:@"developerExtrasEnabled"];
    draw_at_full_speed(conf.preferences);
    // A video in a design plays as it does in Safari. AirPlay is on unless told otherwise.
    conf.preferences.elementFullscreenEnabled = YES;
    if ([conf.preferences respondsToSelector:@selector(_setAllowsPictureInPictureMediaPlayback:)]) [conf.preferences _setAllowsPictureInPictureMediaPlayback:YES];
    conf.preferences.inactiveSchedulingPolicy = sleeps ? WKInactiveSchedulingPolicySuspend : WKInactiveSchedulingPolicyNone;
    _view = [[EaselWebView alloc] initWithFrame:(NSRect){NSZeroPoint, kRenderSize} configuration:conf];
    _view.navigationDelegate = self;
    _view.UIDelegate = self;
    __weak EaselPage *page = self;
    _asking = [NSTimer scheduledTimerWithTimeInterval:kAskEvery repeats:YES block:^(NSTimer *t) { [page ask]; }];
    _asking.tolerance = kAskEvery / 4;
    // The page's own backing would flash white before it paints.
    [_view setValue:@NO forKey:@"drawsBackground"];
    return self;
}

- (void)load {
    self.loaded = NO;
    [self.canvas pageIsNew];
    [self.view loadRequest:[NSURLRequest requestWithURL:self.url cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:60]];
}

- (void)cover:(NSEdgeInsets)by {
    NSString *js = [NSString stringWithFormat:@"for (const [k, v] of [['left', %.0f], ['top', %.0f]]) document.documentElement.style.setProperty('--covered-' + k, v + 'px'); window.easelPicturesOnly = %d", by.left, by.top, [NSUserDefaults.standardUserDefaults boolForKey:kPicturesOnly]];
    if ([js isEqualToString:self.covered]) return;
    self.covered = js;
    if (self.loaded) return [self.view evaluateJavaScript:js completionHandler:nil];
    // Before the page's own code runs, so that it is laid out right the first time.
    WKUserContentController *c = self.view.configuration.userContentController;
    [c removeAllUserScripts];
    [c addUserScript:[[WKUserScript alloc] initWithSource:js injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
}

// Ends what plays, also when it left the page for the full screen or a window of its own.
- (void)quiet {
    [self.view pauseAllMediaPlaybackWithCompletionHandler:nil];
    [self.view closeAllMediaPresentationsWithCompletionHandler:nil];
}

- (void)drop {
    self.dropped = YES;
    [self quiet];
    [self.asking invalidate];
    [self.view.configuration.userContentController removeScriptMessageHandlerForName:@"easel"];
    [self.view removeFromSuperview];
}

- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {
    // A page that a newer load replaced is no failure.
    if (error.code == NSURLErrorCancelled) return;
    start_server();
    self.wait = self.wait > 0 ? MIN(self.wait * 1.5, kLastRetry) : kFirstRetry;
    later(self.wait, ^{ if (!self.loaded && !self.dropped) [self load]; });
}

- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)nav {
    self.loaded = YES;
    self.wait = 0;
    post(@"server up");
    if (self.covered) [view evaluateJavaScript:self.covered completionHandler:nil];
}

// Shows another project on the page that is there, which is quicker than a new page.
- (void)show:(NSString *)ident path:(NSString *)path {
    self.url = [NSURL URLWithString:[g_base stringByAppendingString:path]];
    if (!self.loaded) return [self load];
    [self quiet];
    [self.view evaluateJavaScript:[NSString stringWithFormat:@"window.easelShow(%@)", js_string(ident)] completionHandler:nil];
    check_server();
}

// Something was asked for: stay awake until a while after the last such time, then start over.
// Hundreds of designs leave hundreds of megabytes in the page's process, which WebKit keeps.
- (void)work {
    NSUInteger now = ++self.jobs;
    if (!self.awake) {
        self.awake = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep reason:@"Taking pictures of designs"];
        self.weighing = [NSTimer scheduledTimerWithTimeInterval:kWeighEvery repeats:YES block:^(NSTimer *t) { [self weigh]; }];
    }
    later(kRestAfter, ^{
        if (now != self.jobs || !self.awake) return;
        [NSProcessInfo.processInfo endActivity:self.awake];
        self.awake = nil;
        [self.weighing invalidate];
        self.weighing = nil;
    });
    later(kFreshAfter, ^{
        if (now != self.jobs) return;
        note(@"the picture page starts over to free its memory");
        [self startOver];
    });
}

// Ends a page that takes too much. The server then draws what it was drawing one by one, so only
// the component that did it goes without a picture.
- (void)weigh {
    double megabytes = megabytes_of(self.view);
    if (megabytes < kMostMegabytes) return;
    note([NSString stringWithFormat:@"%@ took %.0f MB and starts over", self.url.path, megabytes]);
    [self startOver];
}

- (void)paintAt:(CGFloat)scale {
    if (scale == self.scale || ![self.view respondsToSelector:@selector(_setOverrideDeviceScaleFactor:)]) return;
    self.scale = scale;
    [self.view _setOverrideDeviceScaleFactor:scale];
}

// Whether the page has any reason not to answer: it is out of sight, or not there yet.
- (bool)mayRest {
    if (!self.loaded) return true;
    // A page that hangs sends nothing more, so the last question outlives the work it was put in.
    return self.hidden ? self.awake == nil && self.asked == 0 : (self.view.window.occlusionState & NSWindowOcclusionStateVisible) == 0;
}

- (void)ask {
    if ([self mayRest]) {
        self.asked = 0;
        return;
    }
    NSTimeInterval now = CACurrentMediaTime(), patience = self.hidden ? kRenderPatience : kCanvasPatience;
    if (self.asked == 0) {
        self.asked = now;
        [self.view evaluateJavaScript:@"1" completionHandler:^(id answer, NSError *error) { self.asked = 0; }];
    } else if (now - self.asked >= patience) {
        note([NSString stringWithFormat:@"%@ did not answer for %.0f s and starts over", self.url.path, now - self.asked]);
        self.asked = 0;
        [self startOver];
    }
}

- (void)startOver {
    if ([self.view respondsToSelector:@selector(_killWebContentProcessAndResetState)]) [self.view _killWebContentProcessAndResetState];
    if (self.hidden) [self.hidden setContentSize:kRenderSize];
    [self load];
}

// WebKit's own name for this, which unlike the public one says why: 0 too much memory, 1 too much
// processor time, 2 asked for by the app, 3 a crash, 4 too many crashes in a row.
- (void)_webView:(WKWebView *)view webContentProcessDidTerminateWithReason:(NSInteger)reason {
    if (reason == 2) return;
    note([NSString stringWithFormat:@"the process of %@ ended, reason %ld", self.url.path, (long)reason]);
    [self load];
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
                                                  decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *to = action.request.URL;
    bool frame = action.targetFrame && !action.targetFrame.isMainFrame;
    bool clicked = action.navigationType == WKNavigationTypeLinkActivated;
    if (frame && !clicked) return decide(WKNavigationActionPolicyAllow);
    // A design's own link must not carry the whole canvas away.
    if (is_local(to)) return decide(frame || [to.path isEqualToString:self.url.path] ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
    if (is_web(to)) [NSWorkspace.sharedWorkspace openURL:to];
    decide(WKNavigationActionPolicyCancel);
}

- (WKWebView *)webView:(WKWebView *)view createWebViewWithConfiguration:(WKWebViewConfiguration *)conf
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    if (is_web(action.request.URL)) [NSWorkspace.sharedWorkspace openURL:action.request.URL];
    return nil;
}

- (void)userContentController:(WKUserContentController *)c didReceiveScriptMessage:(WKScriptMessage *)message {
    NSDictionary *m = message.body;
    if (![m isKindOfClass:NSDictionary.class]) return;
    if (self.hidden) [self draw:m since:CACurrentMediaTime()];
    else [self.canvas hear:m];
}

- (void)draw:(NSDictionary *)m since:(NSTimeInterval)asked {
    [self work];
    // The page has nothing left to do and asks for a new process, before what designs leave behind piles up.
    if ([m[@"type"] isEqual:@"restart"]) return [self startOver];
    NSTimeInterval now = CACurrentMediaTime();
    if (now - g_moved < kStill && now - asked < kLongestWait) return later(kStill / 3, ^{ [self draw:m since:asked]; });
    if ([m[@"type"] isEqual:@"cover"]) cover(self.view, m);
    if ([m[@"type"] isEqual:@"snaps"]) snaps(self.view, m);
    if ([m[@"type"] isEqual:@"size"]) {
        // At 1 the page takes a quarter of the memory. Only pictures an agent looks at need 2.
        [self paintAt:[m[@"scale"] isEqual:@1] ? 1 : kShotScale];
        [self.hidden setContentSize:NSMakeSize(MAX(1, [m[@"width"] doubleValue]), MAX(1, [m[@"height"] doubleValue]))];
        [self.view evaluateJavaScript:@"window.easelSized()" completionHandler:nil];
    }
}
@end

// ---- the canvas

NSString *const kPicturesOnly = @"picturesOnly";

// Holds the page over the canvas, and lets the mouse through where the page has nothing.
@interface EaselGlass : NSView
@property (nonatomic, weak) EaselSurface *surface;
@property (nonatomic) NSArray<NSValue *> *designs, *boxes;  // On the canvas, and on the page.
@property (nonatomic) BOOL all;
@end

@implementation EaselGlass
- (BOOL)isFlipped { return YES; }
- (NSView *)hitTest:(NSPoint)point {
    CGPoint p = [self convertPoint:point fromView:self.superview];
    if (!NSPointInRect(p, self.bounds)) return nil;
    bool ours = self.all;
    for (NSValue *box in self.boxes) ours |= CGRectContainsPoint(box.rectValue, p);
    Camera c = self.surface.camera;
    CGPoint on = {(p.x - c.x) / c.zoom, (p.y - c.y) / c.zoom};
    // Until the page has followed the canvas, a design in use lies elsewhere in it than one sees, and the click would miss. The canvas knows better.
    const NSEventType type = NSApp.currentEvent.type;
    const bool isPress = type == NSEventTypeLeftMouseDown || type == NSEventTypeRightMouseDown;
    if (!isPress || self.surface.pageIsThere) for (NSValue *design in self.designs) ours |= CGRectContainsPoint(design.rectValue, on);
    return ours ? [super hitTest:point] : nil;
}
@end

@interface EaselCanvas () <EaselSurfaceOwner>
@property (nonatomic, copy) NSString *ident;
@property (nonatomic) EaselSurface *surface;
@property (nonatomic) EaselGlass *glass;
@property (nonatomic) EaselPictures *pictures;
@property (nonatomic) EaselPage *web;
@property (nonatomic) NSView *message;
@property (nonatomic) NSArray *used;       // Where the designs in use are.
@property (nonatomic) NSUInteger closes;
@property (nonatomic) BOOL told;          // The page said what it shows.
@property (nonatomic) NSString *early;  // Clicked before that.
@property (nonatomic) NSUInteger claims, visits, turn, shown;  // `turn` counts the places the page was sent to, `shown` is the last it is at.
@property (nonatomic) Camera turned;
@property (nonatomic) CALayer *marker;
@end

static __weak EaselCanvas *g_canvas;

void go_to_section(NSString *title) {
    CGRect box = [g_canvas.surface.scene boxOf:title];
    if (!CGRectIsNull(box)) [g_canvas.surface goTo:box];
}

// A project that opens has to say what is on it first.
static NSArray<NSString *> *g_going;  // Its id, a design or nothing, a section or nothing.

static void arrive(void) {
    if (!g_going || ![g_going[0] isEqualToString:g_active] || !g_canvas.told) return;
    NSString *design = g_going[1], *section = g_going[2];
    g_going = nil;
    EaselDesign *d = design.length ? [g_canvas.surface.scene designNamed:design] : nil;
    if (d) {
        [g_canvas.surface goTo:d->rect];
        [g_canvas.surface choose:design];
        [g_canvas picked:design];
    } else if (section.length) go_to_section(section);
}

void go_to(NSString *ident, NSString *design, NSString *section) {
    g_going = @[ ident, design ?: @"", section ?: @"" ];
    if (![g_active isEqualToString:ident]) post([@"open " stringByAppendingString:ident]);
    arrive();
}

static void fill(NSView *view, NSView *in) {
    view.translatesAutoresizingMaskIntoConstraints = NO;
    [in addSubview:view];
    [NSLayoutConstraint activateConstraints:@[
        [view.topAnchor constraintEqualToAnchor:in.topAnchor], [view.bottomAnchor constraintEqualToAnchor:in.bottomAnchor],
        [view.leadingAnchor constraintEqualToAnchor:in.leadingAnchor],
        // Under the sidebar and the toolbar, but only up to the section list.
        [view.trailingAnchor constraintEqualToAnchor:in.safeAreaLayoutGuide.trailingAnchor],
    ]];
}

static NSArray<NSValue *> *rects_of(NSArray *told) {
    NSMutableArray *out = [NSMutableArray new];
    for (NSArray *r in told) [out addObject:[NSValue valueWithRect:NSMakeRect([r[0] doubleValue], [r[1] doubleValue], [r[2] doubleValue], [r[3] doubleValue])]];
    return out;
}

@implementation EaselCanvas

- (NSView *)page { return self.surface; }

- (void)loadView {
    g_canvas = self;
    self.view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 900, 700)];
    self.view.wantsLayer = YES;
    self.view.layer.backgroundColor = ground().CGColor;
    self.surface = [[EaselSurface alloc] initWithFrame:self.view.bounds];
    self.surface.owner = self;
    fill(self.surface, self.view);
    self.glass = [EaselGlass new];
    self.glass.wantsLayer = YES;
    self.glass.surface = self.surface;
    fill(self.glass, self.view);
    self.surface.glass = self.glass.layer;
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(serverChanged) name:kServerChanged object:nil];
    // What a page asked of a server that is gone never comes, so it starts over and waits for the new one.
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(serverGone) name:kServerGone object:nil];
}

- (void)showProject:(NSString *)ident {
    NSString *path = [@"/canvas/" stringByAppendingString:ident];
    if (self.web && [ident isEqualToString:self.ident]) return arrive();
    self.ident = ident;
    [self loadViewIfNeeded];
    [self pageIsNew];
    if (self.web) return [self.web show:ident path:path];
    self.web = [[EaselPage alloc] initWithPath:path sleeps:YES];
    self.web.canvas = self;
    ((EaselWebView *)self.web.view).surface = self.surface;
    fill(self.web.view, self.glass);
    [self viewDidLayout];
    [self.web load];
    [self serverChanged];
}

// Nothing the last page said holds any more.
- (void)pageIsNew {
    self.glass.designs = self.glass.boxes = @[];
    self.glass.all = NO;
    ((EaselWebView *)self.web.view).keeps = NO;
    self.surface.slides = false;
    self.told = NO;
    self.early = nil;
}

// ---- what the page says

- (void)hear:(NSDictionary *)m {
    NSString *type = m[@"type"];
    if ([type isEqual:@"scene"]) {
        NSString *project = m[@"project"];
        if (![project isEqualToString:self.ident]) return;
        if (!self.pictures || ![self.pictures.project isEqualToString:project]) {
            __weak EaselSurface *surface = self.surface;
            self.pictures = [[EaselPictures alloc] initWithFolder:[g_state stringByAppendingFormat:@"/shots/%@", project] changed:^{ [surface wake]; }];
            self.pictures.project = project;
        }
        [self.surface show:[[EaselScene alloc] initWith:m pictures:self.pictures] pictures:self.pictures remembering:project];
        // A page that is new, also after it started over, does not know where the canvas is. Until it does it shows nothing and takes no click.
        const bool first = !self.told;
        self.told = YES;
        if (first) [self.surface sayWhere];
        if (self.early) {
            NSString *early = self.early;
            self.early = nil;
            [self picked:early];
        }
        if (first) arrive();
    } else if ([type isEqual:@"go"]) {
        EaselDesign *d = [self.surface.scene designNamed:m[@"name"]];
        if (d) [self.surface goTo:d->rect];
    } else if ([type isEqual:@"focus"]) {
        [self.surface choose:[m[@"name"] isKindOfClass:NSString.class] ? m[@"name"] : nil];
    } else if ([type isEqual:@"claim"]) {
        // Another design is in use, so one was closed, or will be soon.
        NSArray *designs = m[@"designs"];
        if (designs.count && ![designs isEqual:self.used]) [self collectSoon];
        self.used = designs;
        self.glass.designs = rects_of(m[@"designs"]);
        self.glass.boxes = rects_of(m[@"boxes"]);
        self.glass.all = [m[@"all"] boolValue];
        ((EaselWebView *)self.web.view).keeps = [m[@"keeps"] boolValue];
        const bool slides = [m[@"slides"] boolValue];
        if (slides != self.surface.slides) {
            self.surface.slides = slides;
            // It draws another way now, and lets go of what it had for the first.
            [self.surface wake];
        }
        const NSUInteger now = ++self.claims;
        if (!slides) later(kSlimAfter, ^{ if (now == self.claims) [self slim]; });
    } else if ([type isEqual:@"scrolls"]) {
        NSArray *r = m[@"room"];
        ((EaselWebView *)self.web.view).room = NSEdgeInsetsMake([r[0] doubleValue], [r[1] doubleValue], [r[2] doubleValue], [r[3] doubleValue]);
    }
}

// ---- what the person did

// The designs that were used are gone, but WebKit keeps what they took. A new page has nothing to show either, so nobody sees the change.
- (void)slim {
    if (!self.web.loaded || self.surface.slides) return;
    const NSUInteger now = self.claims;
    if (CACurrentMediaTime() - g_moved < kSlimAfter) return later(kSlimAfter, ^{ if (now == self.claims) [self slim]; });
    const double megabytes = megabytes_of(self.web.view);
    if (megabytes < kSlimFrom) return;
    note([NSString stringWithFormat:@"%@ holds %.0f MB with no design in use, and starts over", self.ident, megabytes]);
    [self.web startOver];
}

// A closed design leaves tens of megabytes that WebKit only looks for when it wants more. Looking stops the page for a moment,
// so it waits until the person has left mouse and keyboard alone.
- (void)collectSoon {
    const NSUInteger now = ++self.closes;
    later(kCollectAfter, ^{ if (now == self.closes) [self collect]; });
}

- (void)collect {
    if (CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType) < kUntouched) return [self collectSoon];
    #pragma clang diagnostic push
    #pragma clang diagnostic ignored "-Wdeprecated-declarations"
    WKProcessPool *pool = self.web.view.configuration.processPool;
    #pragma clang diagnostic pop
    if ([pool respondsToSelector:@selector(_garbageCollectJavaScriptObjectsForTesting)]) [pool _garbageCollectJavaScriptObjectsForTesting];
}

- (void)leaves { [self.web.view evaluateJavaScript:@"window.easelLeaves?.()" completionHandler:nil]; }

// The page's own small layer that says which camera it is drawn for. WebKit changes it together with everything else on the page.
static CALayer *turn_layer(CALayer *in) {
    if (in.bounds.size.width == 173 && in.bounds.size.height == 1) return in;
    for (CALayer *each in in.sublayers) {
        CALayer *found = turn_layer(each);
        if (found) return found;
    }
    return nil;
}

- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)layer change:(NSDictionary *)change context:(void *)context {
    const NSUInteger turn = (NSUInteger)lround(((CALayer *)layer).transform.m41);
    if (turn != self.turn || turn == self.shown) return;
    self.shown = turn;
    [self.surface pageTurnsTo:self.turned];
}

- (void)watchTurns {
    if (self.marker.superlayer) return;
    if (self.marker) [self.marker removeObserver:self forKeyPath:@"transform"];
    self.marker = turn_layer(self.web.view.layer);
    [self.marker addObserver:self forKeyPath:@"transform" options:0 context:NULL];
}

- (void)rested:(Camera)c {
    WKWebView *page = self.web.view;
    // It hears as soon as it speaks, which is before WebKit calls it loaded.
    if (!self.told) return;
    [self watchTurns];
    const NSUInteger turn = ++self.turn;
    self.turned = c;
    NSString *js = [NSString stringWithFormat:@"window.easelRested?.({ x: %.4f, y: %.4f, zoom: %.8f, turn: %lu })", c.x, c.y, c.zoom, turn];
    __weak EaselSurface *surface = self.surface;
    [page evaluateJavaScript:js completionHandler:^(id r, NSError *e) {
        // The first time there is no layer to watch yet. This comes a frame late.
        [page _doAfterNextPresentationUpdate:^{
            if (self.turn != turn || self.shown == turn) return;
            self.shown = turn;
            [surface pageIsAt:c];
        }];
    }];
}

- (void)moved { g_moved = CACurrentMediaTime(); }

- (void)picked:(NSString *)name {
    // The canvas is there before its page is. What was clicked by then is handed over when the page tells what it shows.
    if (!self.told) { self.early = name; return; }
    WKWebView *page = self.web.view;
    [page evaluateJavaScript:[NSString stringWithFormat:@"window.easelPicked?.(%@)", name ? js_string(name) : @"null"] completionHandler:^(id types, NSError *e) {
        // The click gave the keyboard to the canvas. A field that had it before looks as if it still did, and hears nothing.
        if ([types isKindOfClass:NSNumber.class] && [types boolValue]) [page.window makeFirstResponder:page];
    }];
}

- (void)measured:(Smoothness)how {
    // With a design in use nobody tells when a picture was on screen.
    NSString *shown = how.fps ? [NSString stringWithFormat:@"%.0f pictures a second on screen, slowest %.0f ms, %d of %d late", how.fps, how.worst, how.late, how.frames] : [NSString stringWithFormat:@"%d pictures with the page", how.frames];
    note([NSString stringWithFormat:@"%@ on %@: %@. At most %.1f ms until the next was asked for, %.1f ms to make it, %.1f ms on the chip", self.ident, self.view.window.screen.localizedName, shown, how.asked, how.made, how.chip]);
}

- (void)zoomBy:(double)factor { [self.surface zoomBy:factor]; }
- (void)showAll { if (self.surface.scene) [self.surface goTo:self.surface.scene->bounds]; }
- (void)showChosen {
    EaselScene *scene = self.surface.scene;
    EaselDesign *chosen = [scene designNamed:scene ? scene->focused : nil];
    if (chosen) [self.surface goTo:chosen->rect];
}
- (void)picturesOnly {
    [self viewDidLayout];
    [self.web.view evaluateJavaScript:@"window.easelModeChanged?.()" completionHandler:nil];
}

- (void)viewDidLayout {
    [super viewDidLayout];
    self.surface.covered = self.view.safeAreaInsets;
    [self.web cover:self.view.safeAreaInsets];
}

- (void)viewWillAppear {
    [super viewWillAppear];
    self.visits++;
}

- (void)viewDidDisappear {
    [super viewDidDisappear];
    [self.web quiet];
    NSUInteger now = ++self.visits;
    later(kDropAfter, ^{
        if (now != self.visits) return;
        [self.web drop];
        self.web = nil;
        self.pictures = nil;
        [self.surface show:nil pictures:nil remembering:@""];
    });
}

- (void)drawCovered:(BOOL)on {
    WKWebView *page = self.web.view;
    if (![page respondsToSelector:@selector(_setWindowOcclusionDetectionEnabled:)]) return;
    [page _setWindowOcclusionDetectionEnabled:!on];
    // WebKit looks again only when it hears this.
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidChangeOcclusionStateNotification object:self.view.window];
}

- (void)serverGone { [self.web load]; }

- (void)serverChanged {
    [self.message removeFromSuperview];
    self.message = nil;
    self.glass.hidden = self.surface.hidden = g_server_problem.length > 0;
    if (!g_server_problem.length || !self.viewLoaded) return;
    self.message = message_view(@"exclamationmark.triangle", @"Easel’s server did not start", g_server_problem, nil);
    [self.view addSubview:self.message];
    [NSLayoutConstraint activateConstraints:@[
        [self.message.centerXAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.centerXAnchor],
        [self.message.centerYAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.centerYAnchor],
    ]];
}
@end

// ---- the picture page

static EaselPage *g_render;

// Opens the hidden page. Its window is ordered in, because WebKit stops painting a page whose
// window is not, but it is fully clear, far off every screen, and takes neither clicks nor focus.
void easel_render(void) {
    g_render = [[EaselPage alloc] initWithPath:@"/render" sleeps:NO];
    NSPanel *w = [[NSPanel alloc] initWithContentRect:(NSRect){{-30000, -30000}, kRenderSize}
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO];
    w.releasedWhenClosed = NO;
    w.hidesOnDeactivate = NO;
    w.alphaValue = 0;
    w.ignoresMouseEvents = YES;
    w.excludedFromWindowsMenu = YES;
    w.tabbingMode = NSWindowTabbingModeDisallowed;
    w.animationBehavior = NSWindowAnimationBehaviorNone;
    w.collectionBehavior = NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle | NSWindowCollectionBehaviorCanJoinAllSpaces;
    w.contentView = g_render.view;
    g_render.hidden = w;
    [g_render paintAt:kShotScale];
    if ([g_render.view respondsToSelector:@selector(_setWindowOcclusionDetectionEnabled:)]) [g_render.view _setWindowOcclusionDetectionEnabled:NO];
    [w orderBack:nil];
    [g_render load];
}
