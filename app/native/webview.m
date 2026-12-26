// The parts of Easel that Blood's `ui` has no words for: the web view on top of the Metal view, the
// hidden web view that takes pictures, menu items, file watching and picture decoding.
//
// Everything runs on the main thread, inside Blood's own event pump. News goes to Blood as short
// text lines: `post` queues one and writes a byte to a pipe that Blood watches.
#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
#import <ImageIO/ImageIO.h>
#import <QuartzCore/QuartzCore.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <WebKit/WebKit.h>
#include <fcntl.h>
#include <unistd.h>

static const CGFloat kPanelRadius = 12.0;
static const CGFloat kShotScale = 2.0;
// The copies of a 2x picture: the page's own size, half and an eighth of it, each made from the last.
static NSString *const kCopies[] = {@"l", @"m", @"s"};
static const double kShares[] = {0.5, 0.5, 0.25};
static const double kJpegQuality = 0.85;
static const NSSize kRenderSize = {1440, 900};
static const NSTimeInterval kFirstRetry = 0.1;
static const NSTimeInterval kLastRetry = 5;
// How long the canvas stays loaded behind Home, so going back and forth is instant.
static const NSTimeInterval kUnloadAfter = 90;
// How long after its last picture the picture page starts over, to give back what the designs left.
static const NSTimeInterval kFreshAfter = 30;

static NSMutableArray<NSString *> *g_news;
static int g_pipe[2] = {-1, -1};

static void post(NSString *line) {
    [g_news addObject:line];
    (void)write(g_pipe[1], "x", 1);
}

static NSString *text_of(const uint8_t *bytes, size_t len) {
    return [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding] ?: @"";
}

static bool is_local(NSURL *url) {
    NSString *host = url.host.lowercaseString;
    return [host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"] || [host isEqualToString:@"::1"];
}

static NSString *js_string(NSString *s) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:@[ s ] options:0 error:nil];
    NSString *list = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    return [list substringWithRange:NSMakeRange(1, list.length - 2)];
}

// ---- keys -------------------------------------------------------------------------------------

static NSString *own_key(NSEvent *e) {
    NSEventModifierFlags mods = e.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagShift |
                                                   NSEventModifierFlagOption | NSEventModifierFlagControl);
    if (e.keyCode == 48 && (mods & ~NSEventModifierFlagShift) == NSEventModifierFlagControl) {
        return (mods & NSEventModifierFlagShift) ? @"key previous" : @"key next";
    }
    return nil;
}

// A design page must not swallow the app's own shortcuts, so they are tried before the page sees them.
@interface EaselWebView : WKWebView
@end

@implementation EaselWebView
- (BOOL)performKeyEquivalent:(NSEvent *)e {
    NSString *own = own_key(e);
    if (own) {
        post(own);
        return YES;
    }
    for (NSMenuItem *top in NSApp.mainMenu.itemArray) {
        if (![top.submenu.identifier isEqualToString:@"easel"]) continue;
        if ([top.submenu performKeyEquivalent:e]) return YES;
    }
    return [super performKeyEquivalent:e];
}
- (void)keyDown:(NSEvent *)e {
    NSString *own = own_key(e);
    if (own) post(own);
    else [super keyDown:e];
}
@end

@interface EaselMenu : NSObject
@end

@implementation EaselMenu
- (void)news:(NSMenuItem *)item { post(item.representedObject); }
@end

static EaselMenu *g_menu;

static NSMenuItem *menu_item(NSString *title, NSString *key, NSEventModifierFlags mods, NSString *news) {
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:title action:@selector(news:) keyEquivalent:key];
    item.keyEquivalentModifierMask = mods;
    item.target = g_menu;
    item.representedObject = news;
    return item;
}

static void add_menu(void) {
    g_menu = [EaselMenu new];
    NSMenu *tabs = [[NSMenu alloc] initWithTitle:@"Tabs"];
    tabs.identifier = @"easel";
    [tabs addItem:menu_item(@"Show or Hide Sidebar", @"b", NSEventModifierFlagCommand, @"key sidebar")];
    [tabs addItem:NSMenuItem.separatorItem];
    [tabs addItem:menu_item(@"Close Tab", @"w", NSEventModifierFlagCommand, @"key close")];
    [tabs addItem:menu_item(@"Next Tab", @"\t", NSEventModifierFlagControl, @"key next")];
    [tabs addItem:menu_item(@"Previous Tab", @"\t", NSEventModifierFlagControl | NSEventModifierFlagShift, @"key previous")];
    [tabs addItem:NSMenuItem.separatorItem];
    for (int i = 1; i <= 9; i++) {
        NSString *n = [NSString stringWithFormat:@"%d", i];
        [tabs addItem:menu_item([@"Tab " stringByAppendingString:n], n, NSEventModifierFlagCommand,
                                [@"key tab " stringByAppendingString:n])];
    }
    NSMenuItem *top = [NSMenuItem new];
    top.submenu = tabs;
    // Before Blood's Window menu, whose own Close also answers to cmd+W.
    [NSApp.mainMenu insertItem:top atIndex:MIN((NSInteger)1, NSApp.mainMenu.numberOfItems)];
}

// ---- pictures -----------------------------------------------------------------------------------

static NSString *g_shots;

static bool allowed_shot(NSString *path) {
    if (![path isKindOfClass:NSString.class] || ![path.pathExtension isEqualToString:@"png"]) return false;
    NSString *real = path.stringByStandardizingPath;
    return [real hasPrefix:[g_shots stringByAppendingString:@"/"]];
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

static void snap(WKWebView *view, NSDictionary *m) {
    NSString *job = [m[@"job"] isKindOfClass:NSString.class] ? m[@"job"] : @"";
    NSString *path = m[@"path"];
    CGRect rect = CGRectMake([m[@"x"] doubleValue], [m[@"y"] doubleValue], [m[@"width"] doubleValue], [m[@"height"] doubleValue]);
    if (!allowed_shot(path)) return answer_snap(view, job, @"pictures can only be written under the shots folder");
    if (rect.size.width < 1 || rect.size.height < 1) return answer_snap(view, job, @"the picture has no size");
    WKSnapshotConfiguration *conf = [WKSnapshotConfiguration new];
    conf.rect = rect;
    conf.afterScreenUpdates = YES;
    [view takeSnapshotWithConfiguration:conf completionHandler:^(NSImage *image, NSError *error) {
        CGImageRef cg = [image CGImageForProposedRect:NULL context:nil hints:nil];
        if (!cg) return answer_snap(view, job, error.localizedDescription ?: @"the page gave no picture");
        CGImageRetain(cg);
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            NSString *wrong = write_shot(cg, path);
            CGImageRelease(cg);
            dispatch_async(dispatch_get_main_queue(), ^{
                answer_snap(view, job, wrong);
                if ([path.lastPathComponent isEqualToString:@"cover.png"]) post(@"files");
            });
        });
    }];
}

// ---- the server ------------------------------------------------------------------------------------

static NSTask *g_serve;

// Runs this program again as `Easel serve`, which starts the server and waits for its first answer,
// so that the window never waits.
static void start_server(void) {
    if (g_serve) return;
    NSTask *t = [NSTask new];
    t.executableURL = NSBundle.mainBundle.executableURL;
    t.arguments = @[ @"serve" ];
    NSPipe *said = [NSPipe pipe];
    t.standardError = said;
    t.terminationHandler = ^(NSTask *done) {
        NSData *text = [said.fileHandleForReading readDataToEndOfFile];
        dispatch_async(dispatch_get_main_queue(), ^{
            g_serve = nil;
            if (done.terminationStatus == 0) return;
            NSString *why = [[NSString alloc] initWithData:text encoding:NSUTF8StringEncoding] ?: @"";
            why = [why stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            post([@"server failed " stringByAppendingString:[why stringByReplacingOccurrencesOfString:@"\n" withString:@" "]]);
        });
    };
    if ([t launchAndReturnError:nil]) g_serve = t;
}

// ---- web views -----------------------------------------------------------------------------------

@interface EaselPage : NSObject <WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler>
@property (nonatomic, strong) WKWebView *view;
@property (nonatomic, strong) NSWindow *hidden;
@property (nonatomic, copy) NSURL *url;
@property (nonatomic, copy) NSString *wanted;
@property (nonatomic) BOOL loaded;
@property (nonatomic) BOOL gone;
@property (nonatomic) NSUInteger snaps;
@property (nonatomic) NSTimeInterval wait;
@end

@interface WKWebView (EaselPrivate)
- (void)_setOverrideDeviceScaleFactor:(CGFloat)scale;
- (void)_setWindowOcclusionDetectionEnabled:(BOOL)on;
- (void)_killWebContentProcessAndResetState;
@end

@implementation EaselPage

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super init];
    WKWebViewConfiguration *conf = [WKWebViewConfiguration new];
    [conf.userContentController addScriptMessageHandler:self name:@"easel"];
    conf.preferences.elementFullscreenEnabled = NO;
    [conf.preferences setValue:@YES forKey:@"developerExtrasEnabled"];
    _view = [[EaselWebView alloc] initWithFrame:frame configuration:conf];
    _view.navigationDelegate = self;
    _view.UIDelegate = self;
    // The page's own backing would flash white before it paints; the panel behind it has the colour.
    [_view setValue:@NO forKey:@"drawsBackground"];
    return self;
}

- (void)go:(NSURL *)url {
    self.url = url;
    self.loaded = NO;
    [self.view loadRequest:[NSURLRequest requestWithURL:url cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:60]];
}

- (void)show:(NSString *)project base:(NSString *)base {
    self.wanted = project;
    self.url = [NSURL URLWithString:[NSString stringWithFormat:@"%@/canvas/%@", base, project]];
    if (self.loaded) {
        [self.view evaluateJavaScript:[NSString stringWithFormat:@"window.easelShow(%@)", js_string(project)] completionHandler:nil];
        return;
    }
    [self go:self.url];
}

- (void)retry {
    self.loaded = NO;
    start_server();
    self.wait = self.wait > 0 ? MIN(self.wait * 1.5, kLastRetry) : kFirstRetry;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(self.wait * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (!self.loaded && !self.gone) [self go:self.url];
    });
}

- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)error {
    if (error.code != NSURLErrorCancelled && error.code != 102) [self retry];
}

- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)nav {
    self.loaded = YES;
    self.wait = 0;
    post(@"server up");
    // The tab may have changed while the first page was still loading.
    if (self.wanted && ![view.URL.lastPathComponent isEqualToString:self.wanted]) {
        [view evaluateJavaScript:[NSString stringWithFormat:@"window.easelShow(%@)", js_string(self.wanted)] completionHandler:nil];
    }
}

// Hundreds of designs leave hundreds of megabytes in the page's process, which WebKit keeps.
- (void)freshenLater {
    NSUInteger now = ++self.snaps;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kFreshAfter * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (now != self.snaps || ![self.view respondsToSelector:@selector(_killWebContentProcessAndResetState)]) return;
        [self.view _killWebContentProcessAndResetState];
        [self.hidden setContentSize:kRenderSize];
        [self go:self.url];
    });
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view { [self go:self.url]; }

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
                                                  decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *to = action.request.URL;
    bool frame = action.targetFrame && !action.targetFrame.isMainFrame;
    bool clicked = action.navigationType == WKNavigationTypeLinkActivated;
    bool web = [to.scheme isEqualToString:@"http"] || [to.scheme isEqualToString:@"https"] || [to.scheme isEqualToString:@"mailto"];
    if (frame && !clicked) return decide(WKNavigationActionPolicyAllow);
    if (is_local(to)) {
        // A design's own link must not carry the whole canvas away.
        bool ours = [to.path isEqualToString:self.url.path] || [to.path hasPrefix:@"/canvas/"];
        return decide(frame || ours ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
    }
    if (web) [NSWorkspace.sharedWorkspace openURL:to];
    decide(web || !frame ? WKNavigationActionPolicyCancel : WKNavigationActionPolicyAllow);
}

- (WKWebView *)webView:(WKWebView *)view createWebViewWithConfiguration:(WKWebViewConfiguration *)conf
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    NSURL *to = action.request.URL;
    if ([to.scheme isEqualToString:@"http"] || [to.scheme isEqualToString:@"https"]) [NSWorkspace.sharedWorkspace openURL:to];
    return nil;
}

- (void)userContentController:(WKUserContentController *)c didReceiveScriptMessage:(WKScriptMessage *)message {
    NSDictionary *m = message.body;
    if (![m isKindOfClass:NSDictionary.class]) return;
    if ([m[@"type"] isEqual:@"snap"]) {
        snap(self.view, m);
        if (self.hidden) [self freshenLater];
    }
    if ([m[@"type"] isEqual:@"size"] && self.hidden) {
        NSSize size = NSMakeSize(MAX(1, [m[@"width"] doubleValue]), MAX(1, [m[@"height"] doubleValue]));
        [self.hidden setContentSize:size];
        [self.view evaluateJavaScript:@"window.easelSized()" completionHandler:nil];
    }
}
@end

// ---- the panel -----------------------------------------------------------------------------------

static NSWindow *g_window;
static NSView *g_metal;
static NSView *g_panel;
static EaselPage *g_canvas;
static EaselPage *g_render;

@interface EaselPanel : NSView
@end

@implementation EaselPanel
- (BOOL)wantsUpdateLayer { return YES; }
- (void)updateLayer {
    bool dark = [[self.effectiveAppearance bestMatchFromAppearancesWithNames:@[ NSAppearanceNameAqua, NSAppearanceNameDarkAqua ]]
        isEqualToString:NSAppearanceNameDarkAqua];
    self.layer.backgroundColor = (dark ? [NSColor colorWithSRGBRed:0.086 green:0.086 blue:0.094 alpha:1] : NSColor.whiteColor).CGColor;
}
@end

@interface EaselWatch : NSObject
@end

@implementation EaselWatch
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    post(@"theme");
}
@end

static EaselWatch *g_watch;

// Takes over the window Blood just opened. 0 until there is one.
uint64_t easel_attach(const uint8_t *shots, size_t shots_len) {
    if (g_window) return 1;
    for (NSWindow *w in NSApp.windows) {
        if ((w.styleMask & NSWindowStyleMaskTitled) && w.contentView.subviews.count > 0) g_window = w;
    }
    if (!g_window) return 0;
    for (NSView *v in g_window.contentView.subviews) {
        if ([NSStringFromClass(v.class) isEqualToString:@"UiMetalView"]) g_metal = v;
    }
    // One picture on screen and one being drawn. A third would cost 17 MB for a window this still.
    if ([g_metal.layer isKindOfClass:CAMetalLayer.class]) ((CAMetalLayer *)g_metal.layer).maximumDrawableCount = 2;
    g_shots = text_of(shots, shots_len).stringByStandardizingPath;
    [g_window setFrameAutosaveName:@"Easel"];
    add_menu();
    g_watch = [EaselWatch new];
    [NSApp addObserver:g_watch forKeyPath:@"effectiveAppearance" options:0 context:NULL];
    return 1;
}

int32_t easel_news_fd(void) {
    if (g_pipe[0] < 0) {
        g_news = [NSMutableArray new];
        if (pipe(g_pipe) != 0) return -1;
        for (int i = 0; i < 2; i++) {
            fcntl(g_pipe[i], F_SETFL, O_NONBLOCK);
            fcntl(g_pipe[i], F_SETFD, FD_CLOEXEC);
        }
        // Blood waits for an event once the window is open; this is the first, so the start goes on.
        post(@"start");
    }
    return g_pipe[0];
}

// The next line of news in `out`, and its length; 0 when there is none.
uint64_t easel_next_news(uint8_t *out, size_t cap) {
    char sink[64];
    while (read(g_pipe[0], sink, sizeof sink) > 0) {}
    if (g_news.count == 0) return 0;
    NSData *line = [g_news[0] dataUsingEncoding:NSUTF8StringEncoding];
    [g_news removeObjectAtIndex:0];
    size_t n = MIN(line.length, cap);
    memcpy(out, line.bytes, n);
    return n;
}

uint32_t easel_dark(void) {
    NSAppearance *look = NSApplication.sharedApplication.effectiveAppearance;
    return [[look bestMatchFromAppearancesWithNames:@[ NSAppearanceNameAqua, NSAppearanceNameDarkAqua ]] isEqualToString:NSAppearanceNameDarkAqua];
}

static void unload(void) {
    g_canvas.gone = YES;
    [g_canvas.view.configuration.userContentController removeScriptMessageHandlerForName:@"easel"];
    [g_canvas.view stopLoading];
    [g_panel removeFromSuperview];
    g_canvas = nil;
    g_panel = nil;
}

static void unload_later(void) {
    static int visit = 0;
    int now = ++visit;
    if (!g_panel.hidden) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kUnloadAfter * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (now == visit && g_panel.hidden) unload();
    });
}

// Puts the canvas panel `left` and `top` points into the window, `gap` from its other two edges.
// `rest` is where `left` is heading while the sidebar slides.
void easel_place(float left, float rest, float top, float gap, uint32_t visible) {
    if (!g_panel) return;
    NSRect all = g_window.contentView.bounds;
    CGFloat h = MAX(1, all.size.height - top - gap);
    CGFloat w = MAX(1, all.size.width - left - gap);
    // On the way the page keeps the wider of its two widths, and is laid out again only once.
    CGFloat page = left == rest ? w : MAX(g_canvas.view.frame.size.width, all.size.width - rest - gap);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    NSRect frame = NSMakeRect(left, gap, w, h);
    // The page follows the panel by itself only while the window is resized.
    g_panel.autoresizesSubviews = NO;
    if (!NSEqualRects(g_panel.frame, frame)) g_panel.frame = frame;
    g_panel.autoresizesSubviews = YES;
    NSRect inner = NSMakeRect(0, 0, page, h);
    if (!NSEqualRects(g_canvas.view.frame, inner)) g_canvas.view.frame = inner;
    bool show = visible != 0;
    if (g_panel.hidden == show) {
        g_panel.hidden = !show;
        [g_window makeFirstResponder:show ? g_canvas.view : g_metal];
        unload_later();
    }
    [CATransaction commit];
}

static void make_canvas(void) {
    if (g_canvas) return;
    NSRect frame = NSMakeRect(0, 0, 800, 600);
    g_canvas = [[EaselPage alloc] initWithFrame:frame];
    g_panel = [[EaselPanel alloc] initWithFrame:frame];
    g_panel.wantsLayer = YES;
    g_panel.layer.cornerRadius = kPanelRadius;
    g_panel.layer.cornerCurve = kCACornerCurveContinuous;
    g_panel.layer.masksToBounds = YES;
    g_panel.hidden = YES;
    g_panel.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    g_canvas.view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [g_panel addSubview:g_canvas.view];
    [g_window.contentView addSubview:g_panel positioned:NSWindowAbove relativeTo:g_metal];
}

void easel_show(const uint8_t *base, size_t base_len, const uint8_t *project, size_t project_len) {
    make_canvas();
    [g_canvas show:text_of(project, project_len) base:text_of(base, base_len)];
}

// Opens the hidden page that draws frames for pictures. Its window is ordered in, because WebKit
// stops painting a page whose window is not, but it is fully clear, far off every screen, and can
// take neither clicks nor focus.
void easel_render(const uint8_t *url, size_t url_len) {
    if (g_render) return;
    g_render = [[EaselPage alloc] initWithFrame:(NSRect){NSZeroPoint, kRenderSize}];
    NSWindow *w = [[NSWindow alloc] initWithContentRect:(NSRect){{-30000, -30000}, kRenderSize} styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    w.releasedWhenClosed = NO;
    w.alphaValue = 0;
    w.ignoresMouseEvents = YES;
    w.excludedFromWindowsMenu = YES;
    w.animationBehavior = NSWindowAnimationBehaviorNone;
    w.collectionBehavior = NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle | NSWindowCollectionBehaviorCanJoinAllSpaces;
    w.contentView = g_render.view;
    g_render.hidden = w;
    if ([g_render.view respondsToSelector:@selector(_setOverrideDeviceScaleFactor:)]) [g_render.view _setOverrideDeviceScaleFactor:kShotScale];
    if ([g_render.view respondsToSelector:@selector(_setWindowOcclusionDetectionEnabled:)]) [g_render.view _setWindowOcclusionDetectionEnabled:NO];
    [w orderBack:nil];
    [g_render go:[NSURL URLWithString:text_of(url, url_len)]];
}

// ---- moving the window -----------------------------------------------------------------------------

// Called while the mouse button is down on an empty part of the title bar.
void easel_drag_window(void) {
    NSEvent *e = NSApp.currentEvent;
    if (e.type != NSEventTypeLeftMouseDown) return;
    if (e.clickCount == 2) [g_window performZoom:nil];
    else [g_window performWindowDragWithEvent:e];
}

// ---- files -----------------------------------------------------------------------------------------

static FSEventStreamRef g_stream;
static NSString *g_paths;

static void on_files(ConstFSEventStreamRef s, void *info, size_t n, void *paths, const FSEventStreamEventFlags *f, const FSEventStreamEventId *ids) {
    // Of the state folder only the top and the project list matter: pictures and caches change all the time.
    const char *state = info, **changed = paths;
    size_t len = strlen(state);
    for (size_t i = 0; i < n; i++) {
        if (strncmp(changed[i], state, len) == 0 && changed[i][len] != 0 && strncmp(changed[i] + len, "projects/", 9) != 0) continue;
        if (![g_news containsObject:@"files"]) post(@"files");
        return;
    }
}

// Watches these folders, one path per line and the state folder first. The same list again changes nothing.
void easel_watch(const uint8_t *paths, size_t len) {
    NSString *list = text_of(paths, len);
    if ([list isEqualToString:g_paths]) return;
    g_paths = list;
    if (g_stream) {
        FSEventStreamStop(g_stream);
        FSEventStreamInvalidate(g_stream);
        FSEventStreamRelease(g_stream);
    }
    NSArray *all = [list componentsSeparatedByString:@"\n"];
    static char state[PATH_MAX + 1];
    if (!realpath([all[0] fileSystemRepresentation], state)) return;
    strlcat(state, "/", sizeof state);
    FSEventStreamContext context = {.info = state};
    g_stream = FSEventStreamCreate(NULL, on_files, &context, (__bridge CFArrayRef)all, kFSEventStreamEventIdSinceNow, 0.15, kFSEventStreamCreateFlagNone);
    if (!g_stream) return;
    FSEventStreamSetDispatchQueue(g_stream, dispatch_get_main_queue());
    FSEventStreamStart(g_stream);
}

// Fills `rgba` with the picture at `path`, scaled to cover w by h pixels. 0 when it cannot be read.
uint64_t easel_picture(const uint8_t *path, size_t path_len, uint32_t w, uint32_t h, uint8_t *rgba, size_t cap) {
    if (cap < (size_t)w * h * 4) return 0;
    NSURL *url = [NSURL fileURLWithPath:text_of(path, path_len)];
    CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
    if (!src) return 0;
    NSDictionary *opts = @{
        (id)kCGImageSourceCreateThumbnailFromImageAlways : @YES,
        (id)kCGImageSourceThumbnailMaxPixelSize : @(MAX(w, h) * 2),
        (id)kCGImageSourceShouldCache : @NO,
    };
    CGImageRef image = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)opts);
    CFRelease(src);
    if (!image) return 0;
    CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(rgba, w, h, 8, (size_t)w * 4, srgb, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(srgb);
    if (c) {
        CGFloat iw = CGImageGetWidth(image), ih = CGImageGetHeight(image);
        CGFloat k = MAX(w / iw, h / ih);
        CGContextSetInterpolationQuality(c, kCGInterpolationHigh);
        CGContextSetRGBFillColor(c, 1, 1, 1, 1);
        CGContextFillRect(c, CGRectMake(0, 0, w, h));
        CGContextDrawImage(c, CGRectMake((w - iw * k) / 2, h - ih * k, iw * k, ih * k), image);
        CGContextRelease(c);
    }
    CGImageRelease(image);
    if (!c) return 0;
    for (size_t i = 3; i < (size_t)w * h * 4; i += 4) rgba[i] = 255;
    return 1;
}
