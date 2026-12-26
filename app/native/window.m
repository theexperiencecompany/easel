// The one window: sidebar, toolbar, and Home or the canvas beside them.
#import "easel.h"

static NSToolbarItemIdentifier const kSidebarItem = @"sidebar", kHomeItem = @"home", kTabsItem = @"tabs", kFinderItem = @"finder";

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
@end

static EaselWindow *g_window;

@implementation EaselWindow

- (instancetype)initWithSidebar:(bool)shown {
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
    split.splitViewItems = @[ side, content ];
    split.splitView.autosaveName = @"EaselSidebar";
    side.collapsed = !shown;

    NSWindow *w = [NSWindow windowWithContentViewController:split];
    self = [super initWithWindow:w];
    _split = split;
    _list = list;
    _main = main;
    _tabs = [EaselTabs new];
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
    w.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
    [w setContentSize:NSMakeSize(1240, 800)];
    [w center];
    [w setFrameAutosaveName:@"Easel"];
    point_at_controls(w);
    [side addObserver:self forKeyPath:@"collapsed" options:0 context:NULL];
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
    // On a canvas its tab says all this.
    self.window.titleVisibility = p ? NSWindowTitleHidden : NSWindowTitleVisible;
    // Nothing lies between the canvas and the buttons over it.
    self.window.titlebarAppearsTransparent = p != nil;
    [self.main showActive];
    [self showItems];
}

// Leaves out the buttons that have nothing to do right now.
- (void)showItems {
    bool project = ![g_active isEqualToString:kHome];
    for (NSToolbarItem *item in self.window.toolbar.items) {
        // The sidebar has Home too.
        if ([item.itemIdentifier isEqualToString:kHomeItem]) item.hidden = !project || !self.split.splitViewItems[0].collapsed;
        if ([item.itemIdentifier isEqualToString:kFinderItem]) item.hidden = !project;
        if ([item.itemIdentifier isEqualToString:kTabsItem]) item.hidden = g_tabs.count == 0;
    }
}

- (void)observeValueForKeyPath:(NSString *)path ofObject:(NSSplitViewItem *)side change:(NSDictionary *)change context:(void *)context {
    post(side.collapsed ? @"sidebar hidden" : @"sidebar shown");
    [self showItems];
    [self.tabs fit];
}

- (void)windowDidResize:(NSNotification *)n { [self.tabs fit]; }

- (void)goHome:(id)sender { post([@"open " stringByAppendingString:kHome]); }
- (void)showInFinder:(id)sender { post([@"reveal " stringByAppendingString:g_active]); }
- (void)closeTab:(id)sender { post(@"close-current"); }
- (void)nextTab:(id)sender { post(@"next"); }
- (void)previousTab:(id)sender { post(@"previous"); }
- (void)selectTab:(NSMenuItem *)item { post([NSString stringWithFormat:@"tab %ld", (long)item.tag]); }

- (BOOL)validateMenuItem:(NSMenuItem *)item {
    if (item.action == @selector(showInFinder:)) return ![g_active isEqualToString:kHome];
    if (item.action == @selector(nextTab:) || item.action == @selector(previousTab:)) return g_tabs.count > 0;
    if (item.action == @selector(closeTab:)) item.title = [g_active isEqualToString:kHome] ? @"Close Window" : @"Close Tab";
    return YES;
}

- (NSArray<NSToolbarItemIdentifier> *)toolbarDefaultItemIdentifiers:(NSToolbar *)bar {
    return @[ NSToolbarFlexibleSpaceItemIdentifier, kSidebarItem, NSToolbarSidebarTrackingSeparatorItemIdentifier, kHomeItem, kTabsItem,
              NSToolbarFlexibleSpaceItemIdentifier, kFinderItem ];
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
    bool home = [ident isEqualToString:kHomeItem], side = [ident isEqualToString:kSidebarItem];
    item.bordered = YES;
    item.navigational = home;
    item.label = item.toolTip = home ? @"Home" : side ? @"Sidebar" : @"Show in Finder";
    item.image = [NSImage imageWithSystemSymbolName:home ? @"house" : side ? @"sidebar.leading" : @"folder" accessibilityDescription:item.label];
    item.target = side ? self.split : self;
    item.action = home ? @selector(goHome:) : side ? @selector(toggleSidebar:) : @selector(showInFinder:);
    return item;
}
@end

CGFloat sidebar_width(void) {
    NSSplitViewItem *side = g_window.split.splitViewItems.firstObject;
    return !side || side.collapsed ? 0 : NSWidth(side.viewController.view.frame);
}

// Opens the window. What it shows was said before, so it comes up whole.
void easel_window(uint32_t sidebar) {
    g_window = [[EaselWindow alloc] initWithSidebar:sidebar != 0];
    [g_window refresh];
    [g_window.window makeKeyAndOrderFront:nil];
}
