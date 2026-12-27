// The open projects, as one segmented control in the toolbar: each as wide as its title. The icon
// under the mouse turns into a cross that closes the project, as it does in Safari's compact tabs.
#import "easel.h"

static const CGFloat kIconRoom = 34;                 // The icon with the space around it.
static const CGFloat kWidest = 190, kNarrowest = 72; // A segment.
static const CGFloat kOthers = 250;                  // What the buttons beside the tabs need.

@interface EaselTabs ()
@property (nonatomic) NSInteger hot;       // The segment under the mouse, or -1.
@property (nonatomic) NSTrackingArea *area;
@property (nonatomic, readwrite) NSMenuItem *overflow;
@end

@implementation EaselTabs

- (instancetype)init {
    self = [super initWithFrame:NSZeroRect];
    _hot = -1;
    self.trackingMode = NSSegmentSwitchTrackingSelectOne;
    self.segmentStyle = NSSegmentStyleAutomatic;
    self.target = self;
    self.action = @selector(choose);
    self.accessibilityLabel = @"Open projects";
    _overflow = [[NSMenuItem alloc] initWithTitle:@"Open Projects" action:nil keyEquivalent:@""];
    _overflow.submenu = [NSMenu new];
    for (NSNotificationName name in @[ kProjectsChanged, kTabsChanged ]) {
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(reload) name:name object:nil];
    }
    [self reload];
    return self;
}

- (void)reload {
    self.segmentCount = (NSInteger)g_tabs.count;
    [self.overflow.submenu removeAllItems];
    for (NSInteger i = 0; i < self.segmentCount; i++) {
        EaselProject *p = project_of(g_tabs[(NSUInteger)i]);
        [self setLabel:p.title ?: @"" forSegment:i];
        [self setToolTip:p.branch.length ? [NSString stringWithFormat:@"%@\n%@", p.title, p.branch] : p.title forSegment:i];
        [self.cell setTag:i forSegment:i];
        NSMenuItem *item = [self.overflow.submenu addItemWithTitle:p.title ?: @"" action:@selector(selectTab:) keyEquivalent:@""];
        item.tag = i + 1;
        item.state = [p.ident isEqualToString:g_active];
    }
    self.selectedSegment = [g_tabs containsObject:g_active] ? (NSInteger)[g_tabs indexOfObject:g_active] : -1;
    [self showIcons];
    [self fit];
}

- (void)showIcons {
    for (NSInteger i = 0; i < self.segmentCount; i++) {
        const bool news = i != self.hot && project_of(g_tabs[(NSUInteger)i]).news;
        NSImage *icon = [NSImage imageWithSystemSymbolName:i == self.hot ? @"xmark" : news ? @"circle.fill" : @"rectangle.on.rectangle" accessibilityDescription:news ? @"Changed" : nil];
        NSImageSymbolConfiguration *look = [NSImageSymbolConfiguration configurationWithPointSize:news ? 7 : 11 weight:NSFontWeightMedium];
        if (news) look = [look configurationByApplyingConfiguration:[NSImageSymbolConfiguration configurationWithPaletteColors:@[ fresh() ]]];
        [self setImage:[icon imageWithSymbolConfiguration:look] forSegment:i];
        [self setImageScaling:NSImageScaleNone forSegment:i];
    }
}

// As wide as the titles, up to a limit, and narrower when the window has no room for that. When
// even the narrowest do not fit, the toolbar moves them all into its own overflow menu.
- (void)fit {
    NSInteger n = self.segmentCount;
    if (n == 0) return;
    CGFloat room = NSWidth(self.window ? self.window.contentLayoutRect : NSMakeRect(0, 0, 1240, 0)) - kOthers - side_widths();
    CGFloat most = MIN(kWidest, MAX(kNarrowest, room / n));
    for (NSInteger i = 0; i < n; i++) {
        CGFloat title = [[self labelForSegment:i] sizeWithAttributes:@{NSFontAttributeName : self.font ?: [NSFont systemFontOfSize:13]}].width;
        [self setWidth:MIN(most, ceil(title) + kIconRoom + 14) forSegment:i];
    }
    [self sizeToFit];
}

// The toolbar measures its items before there are any tabs, and wants more than nothing.
- (NSSize)intrinsicContentSize {
    NSSize size = super.intrinsicContentSize;
    return NSMakeSize(MAX(1, size.width), MAX(1, size.height));
}

- (NSInteger)segmentAt:(NSPoint)p x:(CGFloat *)inside {
    CGFloat total = 0;
    for (NSInteger i = 0; i < self.segmentCount; i++) total += [self widthForSegment:i];
    CGFloat x = p.x - (NSWidth(self.bounds) - total) / 2;
    for (NSInteger i = 0; i < self.segmentCount; i++) {
        CGFloat w = [self widthForSegment:i];
        if (x >= 0 && x < w) {
            if (inside) *inside = x;
            return i;
        }
        x -= w;
    }
    return -1;
}

- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (self.area) [self removeTrackingArea:self.area];
    self.area = [[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited | NSTrackingActiveInActiveApp | NSTrackingInVisibleRect owner:self userInfo:nil];
    [self addTrackingArea:self.area];
}

- (void)hover:(NSInteger)i {
    if (i == self.hot) return;
    self.hot = i;
    [self showIcons];
}
- (void)mouseMoved:(NSEvent *)e { [self hover:[self segmentAt:[self convertPoint:e.locationInWindow fromView:nil] x:NULL]]; }
- (void)mouseExited:(NSEvent *)e { [self hover:-1]; }

- (void)close:(NSInteger)i {
    if (i >= 0 && i < (NSInteger)g_tabs.count) post([@"close " stringByAppendingString:g_tabs[(NSUInteger)i]]);
}

- (void)mouseDown:(NSEvent *)e {
    CGFloat x = 0;
    NSInteger i = [self segmentAt:[self convertPoint:e.locationInWindow fromView:nil] x:&x];
    if (i >= 0 && i == self.hot && x < kIconRoom) return [self close:i];
    [super mouseDown:e];
}
- (void)otherMouseUp:(NSEvent *)e {
    if (e.buttonNumber == 2) [self close:[self segmentAt:[self convertPoint:e.locationInWindow fromView:nil] x:NULL]];
}

- (void)choose {
    NSInteger i = self.selectedSegment;
    if (i >= 0 && i < (NSInteger)g_tabs.count) post([@"open " stringByAppendingString:g_tabs[(NSUInteger)i]]);
}

- (NSMenu *)menuForEvent:(NSEvent *)e {
    NSInteger i = [self segmentAt:[self convertPoint:e.locationInWindow fromView:nil] x:NULL];
    if (i < 0) return nil;
    NSMenu *menu = [NSMenu new];
    NSMenuItem *close = [menu addItemWithTitle:@"Close" action:@selector(closeFromMenu:) keyEquivalent:@""];
    NSMenuItem *others = [menu addItemWithTitle:@"Close Others" action:self.segmentCount > 1 ? @selector(closeOthersFromMenu:) : nil keyEquivalent:@""];
    close.image = [NSImage imageWithSystemSymbolName:@"xmark" accessibilityDescription:nil];
    close.target = others.target = self;
    close.representedObject = others.representedObject = g_tabs[(NSUInteger)i];
    return menu;
}
- (void)closeFromMenu:(NSMenuItem *)item { post([@"close " stringByAppendingString:item.representedObject]); }
- (void)closeOthersFromMenu:(NSMenuItem *)item { post([@"close-others " stringByAppendingString:item.representedObject]); }
@end
