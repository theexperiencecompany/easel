// The one window: sidebar, toolbar, and Home or the canvas beside them.
#import "easel.h"
#include <dlfcn.h>

static NSToolbarItemIdentifier const kSidebarItem = @"sidebar", kHomeItem = @"home", kTabsItem = @"tabs", kFinderItem = @"finder", kSearchItem = @"search", kSectionsItem = @"sections";

// Shows Home, or the canvas. The canvas outlives a visit to Home.
@interface EaselMain : NSViewController
@property (nonatomic) EaselHome *home;
@property (nonatomic) EaselCanvas *canvas;
@end

@implementation EaselMain

- (void)loadView {
    self.view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 1000, 800)];
    self.home = [EaselHome new];
    self.canvas = [EaselCanvas new];
    [self addChildViewController:self.home];
    [self addChildViewController:self.canvas];
}

- (void)showActive {
    bool home = [g_active isEqualToString:kHome];
    NSViewController *want = home ? self.home : self.canvas, *other = home ? self.canvas : self.home;
    if (!home) [self.canvas showProject:g_active];
    if (want.view.superview) return;
    [other.view removeFromSuperview];
    want.view.frame = self.view.bounds;
    want.view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [self.view addSubview:want.view];
    NSView *first = home ? self.home.grid : self.canvas.page;
    self.view.window.initialFirstResponder = first;
    [self.view.window makeFirstResponder:first];
}
@end

@interface EaselWindow : NSWindowController <NSWindowDelegate, NSToolbarDelegate>
@property (nonatomic) NSSplitViewController *split;
@property (nonatomic) EaselSidebar *list;
@property (nonatomic) EaselMain *main;
@property (nonatomic) EaselTabs *tabs;
@property (nonatomic) BOOL wantsSections;  // While a canvas is on screen. Home has none.
@end

static EaselWindow *g_window;

@implementation EaselWindow

- (instancetype)initWithSidebar:(bool)shown sections:(bool)sections {
    NSSplitViewController *split = [NSSplitViewController new];
    EaselSidebar *list = [EaselSidebar new];
    EaselMain *main = [EaselMain new];
    NSSplitViewItem *side = [NSSplitViewItem sidebarWithViewController:list];
    side.minimumThickness = 200;
    side.maximumThickness = 340;
    side.preferredThicknessFraction = 0.2;
    NSSplitViewItem *content = [NSSplitViewItem splitViewItemWithViewController:main];
    content.minimumThickness = 420;
    // The canvas goes on under the floating sidebar and says to its page how much of it is covered.
    content.automaticallyAdjustsSafeAreaInsets = YES;
    NSSplitViewItem *inspector = [NSSplitViewItem inspectorWithViewController:[EaselSections new]];
    inspector.minimumThickness = 220;
    inspector.maximumThickness = 340;
    inspector.collapsed = YES;
    split.splitViewItems = @[ side, content, inspector ];
    split.splitView.autosaveName = @"EaselSidebar";

    NSWindow *w = [NSWindow windowWithContentViewController:split];
    // Only now: the split view brings back what it saved itself when it comes into the window.
    side.collapsed = !shown;
    self = [super initWithWindow:w];
    _split = split;
    _list = list;
    _main = main;
    _tabs = [EaselTabs new];
    _wantsSections = sections;
    w.delegate = self;
    w.styleMask |= NSWindowStyleMaskFullSizeContentView;
    w.tabbingMode = NSWindowTabbingModeDisallowed;
    w.restorable = NO;
    w.minSize = NSMakeSize(680, 420);
    NSToolbar *bar = [[NSToolbar alloc] initWithIdentifier:@"main"];
    bar.delegate = self;
    bar.displayMode = NSToolbarDisplayModeIconOnly;
    w.toolbar = bar;
    w.toolbarStyle = NSWindowToolbarStyleUnified;
    // One colour from edge to edge, with nothing of its own behind the buttons.
    w.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
    w.titlebarAppearsTransparent = YES;
    // The tabs and the sidebar say it. The title is for the Window menu and Mission Control.
    w.titleVisibility = NSWindowTitleHidden;
    w.backgroundColor = ground();
    [w setContentSize:NSMakeSize(1240, 800)];
    [w center];
    [w setFrameAutosaveName:@"Easel"];
    point_at_controls(w);
    for (NSSplitViewItem *item in @[ side, inspector ]) [item addObserver:self forKeyPath:@"collapsed" options:0 context:NULL];
    for (NSNotificationName name in @[ kProjectsChanged, kTabsChanged ]) {
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(refresh) name:name object:nil];
    }
    return self;
}

- (void)refresh {
    EaselProject *p = project_of(g_active);
    NSUInteger n = g_projects.count;
    self.window.title = p ? p.title : @"Home";
    self.window.subtitle = p ? p.branch : n == 0 ? @"" : n == 1 ? @"1 project" : [NSString stringWithFormat:@"%lu projects", n];
    [self.main showActive];
    self.split.splitViewItems[2].collapsed = !p || !self.wantsSections;
    [self showItems];
}

// Leaves out the buttons that have nothing to do right now.
- (void)showItems {
    bool project = ![g_active isEqualToString:kHome];
    for (NSToolbarItem *item in self.window.toolbar.items) {
        // The sidebar has Home too.
        if ([item.itemIdentifier isEqualToString:kHomeItem]) item.hidden = !self.split.splitViewItems[0].collapsed;
        if ([item.itemIdentifier isEqualToString:kFinderItem] || [item.itemIdentifier isEqualToString:kSectionsItem]) item.hidden = !project;
        if ([item.itemIdentifier isEqualToString:kTabsItem]) item.hidden = g_tabs.count == 0;
    }
}

- (void)observeValueForKeyPath:(NSString *)path ofObject:(NSSplitViewItem *)item change:(NSDictionary *)change context:(void *)context {
    if (item == self.split.splitViewItems[0]) post(item.collapsed ? @"sidebar hidden" : @"sidebar shown");
    else if (![g_active isEqualToString:kHome] && item.collapsed == self.wantsSections) {
        self.wantsSections = !item.collapsed;
        post(item.collapsed ? @"sections hidden" : @"sections shown");
    }
    [self showItems];
    [self.tabs fit];
}

- (void)windowDidResize:(NSNotification *)n { [self.tabs fit]; }

- (void)goHome:(id)sender { post([@"open " stringByAppendingString:kHome]); }
- (void)find:(id)sender { search(self.window); }
- (void)showInFinder:(id)sender { post([@"reveal " stringByAppendingString:g_active]); }
- (void)zoomIn:(id)sender { [self.main.canvas zoomBy:1.4]; }
- (void)zoomOut:(id)sender { [self.main.canvas zoomBy:1 / 1.4]; }
- (void)zoomToFull:(id)sender { [self.main.canvas zoomBy:0]; }
- (void)showAll:(id)sender { [self.main.canvas showAll]; }
- (void)showChosen:(id)sender { [self.main.canvas showChosen]; }
- (void)togglePicturesOnly:(id)sender {
    NSUserDefaults *d = NSUserDefaults.standardUserDefaults;
    [d setBool:![d boolForKey:kPicturesOnly] forKey:kPicturesOnly];
    [self.main.canvas picturesOnly];
}
- (void)closeTab:(id)sender { post(@"close-current"); }
- (void)nextTab:(id)sender { post(@"next"); }
- (void)previousTab:(id)sender { post(@"previous"); }
- (void)selectTab:(NSMenuItem *)item { post([NSString stringWithFormat:@"tab %ld", (long)item.tag]); }

- (BOOL)validateMenuItem:(NSMenuItem *)item {
    if (item.action == @selector(showInFinder:)) return ![g_active isEqualToString:kHome];
    if (item.action == @selector(togglePicturesOnly:)) item.state = [NSUserDefaults.standardUserDefaults boolForKey:kPicturesOnly] ? NSControlStateValueOn : NSControlStateValueOff;
    SEL needs[] = {@selector(zoomIn:), @selector(zoomOut:), @selector(zoomToFull:), @selector(showAll:), @selector(showChosen:)};
    for (int i = 0; i < 5; i++) if (item.action == needs[i]) return ![g_active isEqualToString:kHome];
    if (item.action == @selector(nextTab:) || item.action == @selector(previousTab:)) return g_tabs.count > 0;
    if (item.action == @selector(closeTab:)) item.title = [g_active isEqualToString:kHome] ? @"Close Window" : @"Close Tab";
    return YES;
}

- (NSArray<NSToolbarItemIdentifier> *)toolbarDefaultItemIdentifiers:(NSToolbar *)bar {
    return @[ NSToolbarFlexibleSpaceItemIdentifier, kSidebarItem, NSToolbarSidebarTrackingSeparatorItemIdentifier, kHomeItem, kTabsItem,
              NSToolbarFlexibleSpaceItemIdentifier, kSearchItem, kFinderItem, NSToolbarInspectorTrackingSeparatorItemIdentifier, NSToolbarFlexibleSpaceItemIdentifier, kSectionsItem ];
}
- (NSArray<NSToolbarItemIdentifier> *)toolbarAllowedItemIdentifiers:(NSToolbar *)bar { return [self toolbarDefaultItemIdentifiers:bar]; }

- (NSToolbarItem *)toolbar:(NSToolbar *)bar itemForItemIdentifier:(NSToolbarItemIdentifier)ident willBeInsertedIntoToolbar:(BOOL)flag {
    NSToolbarItem *item = [[NSToolbarItem alloc] initWithItemIdentifier:ident];
    if ([ident isEqualToString:kTabsItem]) {
        item.label = @"Projects";
        item.view = self.tabs;
        // Right after the sidebar, before the title that Home has.
        item.navigational = YES;
        item.menuFormRepresentation = self.tabs.overflow;
        return item;
    }
    NSDictionary<NSString *, NSArray *> *all = @{
        kSidebarItem : @[ @"Sidebar", @"sidebar.leading", self.split, NSStringFromSelector(@selector(toggleSidebar:)) ],
        kHomeItem : @[ @"Home", @"house", self, NSStringFromSelector(@selector(goHome:)) ],
        kSearchItem : @[ @"Search (⌘K)", @"magnifyingglass", self, NSStringFromSelector(@selector(find:)) ],
        kFinderItem : @[ @"Show in Finder", @"folder", self, NSStringFromSelector(@selector(showInFinder:)) ],
        kSectionsItem : @[ @"Sections", @"sidebar.trailing", self.split, NSStringFromSelector(@selector(toggleInspector:)) ],
    };
    NSArray *is = all[ident];
    if (!is) return nil;
    item.bordered = YES;
    item.navigational = [ident isEqualToString:kHomeItem];
    item.label = item.toolTip = is[0];
    item.image = [NSImage imageWithSystemSymbolName:is[1] accessibilityDescription:is[0]];
    item.target = is[2];
    item.action = NSSelectorFromString(is[3]);
    return item;
}
@end

CGFloat side_widths(void) {
    CGFloat all = 0;
    for (NSSplitViewItem *item in g_window.split.splitViewItems) {
        if (item.behavior != NSSplitViewItemBehaviorDefault && !item.collapsed) all += NSWidth(item.viewController.view.frame);
    }
    return all;
}

// Opens the window. What it shows was said before, so it comes up whole.
void easel_window(uint32_t sidebar, uint32_t sections) {
    g_window = [[EaselWindow alloc] initWithSidebar:sidebar != 0 sections:sections != 0];
    [g_window refresh];
    [g_window.window makeKeyAndOrderFront:nil];
}

// An app may always see its own windows. The call that does it is out of the SDK but not out of
// macOS, and what replaced it asks the person for leave to record the whole screen.
void easel_look(const uint8_t *path, size_t len) {
    NSString *to = text_of(path, len);
    bool canvas = ![g_active isEqualToString:kHome];
    if (canvas) {
        // Behind other windows the page may not have drawn what it shows. Give it a moment to.
        [g_window.main.canvas drawCovered:YES];
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:1]];
    }
    CGImageRef (*see)(CGRect, CGWindowListOption, CGWindowID, CGWindowImageOption) = dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    CGImageRef image = NULL;
    // While Mission Control or an animation shows the window small, so is the picture: wait until it is over.
    for (int i = 0; see && i < 30; i++) {
        CGImageRelease(image);
        image = see(CGRectNull, kCGWindowListOptionIncludingWindow, (CGWindowID)g_window.window.windowNumber,
                    kCGWindowImageBoundsIgnoreFraming | kCGWindowImageBestResolution);
        if (image && CGImageGetWidth(image) >= NSWidth(g_window.window.frame)) break;
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    }
    if (canvas) [g_window.main.canvas drawCovered:NO];
    NSData *png = image ? [[[NSBitmapImageRep alloc] initWithCGImage:image] representationUsingType:NSBitmapImageFileTypePNG properties:@{}] : nil;
    CGImageRelease(image);
    if (![png writeToFile:to atomically:YES]) note([@"could not write a picture of the window to " stringByAppendingString:to]);
}
