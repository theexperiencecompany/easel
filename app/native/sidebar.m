// The source list: Home, then the projects.
#import "easel.h"

@interface EaselSidebarCell : NSTableCellView
@property (nonatomic) EaselLabel *branch;
@property (nonatomic) NSTextField *badge;
@end

@implementation EaselSidebarCell

- (instancetype)initWithIdentifier:(NSUserInterfaceItemIdentifier)ident {
    self = [super initWithFrame:NSZeroRect];
    self.identifier = ident;
    bool two = [ident isEqualToString:@"project"], heading = [ident isEqualToString:@"heading"];
    EaselLabel *title = label(heading ? [NSFont systemFontOfSize:11 weight:NSFontWeightBold] : [NSFont systemFontOfSize:13],
                              heading ? NSColor.secondaryLabelColor : NSColor.labelColor);
    self.textField = title;
    NSStackView *words = [NSStackView stackViewWithViews:@[ title ]];
    words.orientation = NSUserInterfaceLayoutOrientationVertical;
    words.alignment = NSLayoutAttributeLeading;
    words.spacing = 1;
    if (two) {
        _branch = label([NSFont systemFontOfSize:11], NSColor.secondaryLabelColor);
        [words addArrangedSubview:_branch];
    }
    NSStackView *row = [NSStackView stackViewWithViews:@[ words ]];
    row.spacing = 7;
    row.translatesAutoresizingMaskIntoConstraints = NO;
    if (!heading) {
        NSDictionary *symbols = @{@"home" : @"house", @"project" : @"rectangle.on.rectangle", @"group" : @"folder", @"section" : @"rectangle.split.3x1"};
        NSImageView *icon = [NSImageView new];
        icon.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:14 weight:NSFontWeightRegular];
        icon.image = [NSImage imageWithSystemSymbolName:symbols[ident] accessibilityDescription:nil];
        [icon.widthAnchor constraintEqualToConstant:20].active = YES;
        self.imageView = icon;
        [row insertArrangedSubview:icon atIndex:0];
    }
    if (two) {
        _badge = [NSTextField labelWithString:@""];
        _badge.font = [NSFont monospacedDigitSystemFontOfSize:12 weight:NSFontWeightRegular];
        _badge.textColor = NSColor.secondaryLabelColor;
        [_badge setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
        [row addArrangedSubview:_badge];
    }
    [words setHuggingPriority:NSLayoutPriorityDefaultLow - 1 forOrientation:NSLayoutConstraintOrientationHorizontal];
    [self addSubview:row];
    [NSLayoutConstraint activateConstraints:@[
        [row.leadingAnchor constraintEqualToAnchor:self.leadingAnchor constant:2], [row.trailingAnchor constraintEqualToAnchor:self.trailingAnchor constant:-4],
        [row.centerYAnchor constraintEqualToAnchor:self.centerYAnchor],
    ]];
    return self;
}
@end

@interface EaselOutline : NSOutlineView
@end

@implementation EaselOutline
- (void)keyDown:(NSEvent *)e {
    if ([e.charactersIgnoringModifiers isEqualToString:@"\r"]) [self sendAction:self.action to:self.target];
    else [super keyDown:e];
}
- (void)resetCursorRects {
    [super resetCursorRects];
    NSRange rows = [self rowsInRect:self.visibleRect];
    for (NSUInteger i = rows.location; i < NSMaxRange(rows); i++) {
        if ([self.delegate outlineView:self shouldSelectItem:[self itemAtRow:(NSInteger)i]]) [self addCursorRect:[self rectOfRow:(NSInteger)i] cursor:NSCursor.pointingHandCursor];
    }
}
@end

// A row of the list, and what is under it.
@interface EaselNode : NSObject
@property (nonatomic, copy) NSString *kind, *name;  // The name is an id for a project, else a title.
@property (nonatomic) NSArray<EaselNode *> *under;
@end

@implementation EaselNode
@end

static EaselNode *node(NSString *kind, NSString *name, NSArray<EaselNode *> *under) {
    EaselNode *n = [EaselNode new];
    n.kind = kind;
    n.name = name;
    n.under = under;
    return n;
}

static bool same(NSArray<EaselNode *> *a, NSArray<EaselNode *> *b) {
    if (a.count != b.count) return false;
    for (NSUInteger i = 0; i < a.count; i++) {
        if (![a[i].kind isEqualToString:b[i].kind] || ![a[i].name isEqualToString:b[i].name] || !same(a[i].under, b[i].under)) return false;
    }
    return true;
}

// With this many rows to look through, a filter is worth its place.
static const NSUInteger kManyRows = 12;

@interface EaselSidebar () <NSOutlineViewDataSource, NSOutlineViewDelegate, NSSearchFieldDelegate>
@property (nonatomic) NSOutlineView *list;
@property (nonatomic) NSSearchField *search;
@property (nonatomic) NSLayoutConstraint *searchHeight;
@property (nonatomic) NSArray<EaselNode *> *nodes;
@property (nonatomic) BOOL filling;
@property (nonatomic, copy) NSString *shown;  // The project on screen when the list was last marked.
@property (nonatomic) NSMutableSet<NSString *> *open;  // Disclosed rows, by name.
@end

@implementation EaselSidebar

- (void)loadView {
    self.open = [NSMutableSet new];
    for (NSNotificationName name in @[ kProjectsChanged, kTabsChanged ]) {
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(reload) name:name object:nil];
    }
    self.list = [EaselOutline new];
    self.list.style = NSTableViewStyleSourceList;
    self.list.headerView = nil;
    self.list.floatsGroupRows = NO;
    self.list.accessibilityLabel = @"Projects";
    NSTableColumn *column = [[NSTableColumn alloc] initWithIdentifier:@"main"];
    [self.list addTableColumn:column];
    self.list.outlineTableColumn = column;
    self.list.dataSource = self;
    self.list.delegate = self;
    self.list.target = self;
    self.list.action = @selector(choose);
    NSScrollView *scroll = [NSScrollView new];
    scroll.drawsBackground = NO;
    scroll.hasVerticalScroller = YES;
    scroll.autohidesScrollers = YES;
    scroll.documentView = self.list;
    self.search = [NSSearchField new];
    self.search.placeholderString = @"Filter";
    self.search.delegate = self;
    self.search.controlSize = NSControlSizeLarge;
    NSView *v = [NSView new];
    for (NSView *part in @[ self.search, scroll ]) {
        part.translatesAutoresizingMaskIntoConstraints = NO;
        [v addSubview:part];
    }
    self.searchHeight = [scroll.topAnchor constraintEqualToAnchor:v.safeAreaLayoutGuide.topAnchor];
    [NSLayoutConstraint activateConstraints:@[
        [self.search.topAnchor constraintEqualToAnchor:v.safeAreaLayoutGuide.topAnchor constant:4],
        [self.search.leadingAnchor constraintEqualToAnchor:v.leadingAnchor constant:12], [self.search.trailingAnchor constraintEqualToAnchor:v.trailingAnchor constant:-12],
        self.searchHeight, [scroll.leadingAnchor constraintEqualToAnchor:v.leadingAnchor],
        [scroll.trailingAnchor constraintEqualToAnchor:v.trailingAnchor], [scroll.bottomAnchor constraintEqualToAnchor:v.bottomAnchor],
    ]];
    self.view = v;
    [self reload];
}

- (void)controlTextDidChange:(NSNotification *)n { [self reload]; }

- (bool)matches:(NSString *)text {
    NSString *want = self.search.stringValue;
    return want.length == 0 || [text localizedStandardContainsString:want];
}

// The sections of the project on screen, those with a group under it.
- (NSArray<EaselNode *> *)sections {
    NSMutableArray<EaselNode *> *out = [NSMutableArray new];
    NSMutableDictionary<NSString *, EaselNode *> *groups = [NSMutableDictionary new];
    for (EaselSection *s in sections_of(g_active)) {
        if (![self matches:s.title] && ![self matches:s.group]) continue;
        EaselNode *one = node(@"section", s.title, @[]);
        if (!s.group.length) { [out addObject:one]; continue; }
        EaselNode *group = groups[s.group];
        if (!group) {
            group = groups[s.group] = node(@"group", s.group, @[]);
            [out addObject:group];
        }
        group.under = [group.under arrayByAddingObject:one];
    }
    return out;
}

- (void)reload {
    if (!self.list) return;
    NSUInteger rows = g_projects.count + sections_of(g_active).count;
    bool filter = rows > kManyRows;
    self.search.hidden = !filter;
    self.searchHeight.constant = filter ? 40 : 0;
    if (!filter) self.search.stringValue = @"";

    NSMutableArray *nodes = [NSMutableArray arrayWithObject:node(@"home", @"Home", @[])];
    if (g_projects.count) [nodes addObject:node(@"heading", @"Projects", @[])];
    for (EaselProject *p in g_projects) {
        bool mine = [p.ident isEqualToString:g_active];
        NSArray *under = mine ? [self sections] : @[];
        // One section says no more than the canvas itself does.
        if (under.count == 1 && !((EaselNode *)under[0]).under.count && !self.search.stringValue.length) under = @[];
        if (mine || [self matches:p.title] || [self matches:p.branch]) [nodes addObject:node(@"project", p.ident, under)];
    }
    if (same(nodes, self.nodes)) {
        for (NSInteger i = 0; i < self.list.numberOfRows; i++) {
            NSTableCellView *cell = [self.list viewAtColumn:0 row:i makeIfNecessary:NO];
            if (cell) [self fill:(EaselSidebarCell *)cell with:[self.list itemAtRow:i]];
        }
        [self mark];
        return;
    }
    self.nodes = nodes;
    // A project shows its sections when it comes on screen, until the person folds them away.
    if (![self.shown isEqualToString:g_active]) [self.open addObject:g_active];
    self.filling = YES;
    [self.list reloadData];
    bool searching = self.search.stringValue.length > 0;
    for (EaselNode *n in nodes) {
        if (!n.under.count || !(searching || [self.open containsObject:n.name])) continue;
        [self.list expandItem:n];
        for (EaselNode *g in n.under) if (g.under.count && (searching || [self.open containsObject:g.name])) [self.list expandItem:g];
    }
    self.filling = NO;
    [self mark];
}

// Selects what is on screen, unless a section of it is selected already.
- (void)mark {
    bool moved = ![self.shown isEqualToString:g_active];
    self.shown = g_active;
    EaselNode *now = [self.list itemAtRow:self.list.selectedRow];
    if (!moved && ([now.kind isEqualToString:@"section"] || [now.kind isEqualToString:@"group"])) return;
    for (EaselNode *n in self.nodes) {
        if (![n.kind isEqualToString:@"home"] && ![n.kind isEqualToString:@"project"]) continue;
        if (![[n.kind isEqualToString:@"home"] ? kHome : n.name isEqualToString:g_active]) continue;
        [self.list selectRowIndexes:[NSIndexSet indexSetWithIndex:(NSUInteger)[self.list rowForItem:n]] byExtendingSelection:NO];
    }
}

- (void)choose {
    EaselNode *n = [self.list itemAtRow:self.list.selectedRow];
    if ([n.kind isEqualToString:@"section"]) return go_to_section(n.name);
    if ([n.kind isEqualToString:@"group"]) {
        id list = self.list.animator;
        [self.list isItemExpanded:n] ? [list collapseItem:n] : [list expandItem:n];
        return;
    }
    NSString *ident = [n.kind isEqualToString:@"home"] ? kHome : n.name;
    if (n && ![ident isEqualToString:g_active]) post([@"open " stringByAppendingString:ident]);
}

- (void)outlineViewItemDidExpand:(NSNotification *)n {
    if (!self.filling && !self.search.stringValue.length) [self.open addObject:((EaselNode *)n.userInfo[@"NSObject"]).name];
}
- (void)outlineViewItemDidCollapse:(NSNotification *)n {
    if (!self.filling && !self.search.stringValue.length) [self.open removeObject:((EaselNode *)n.userInfo[@"NSObject"]).name];
}

- (NSInteger)outlineView:(NSOutlineView *)v numberOfChildrenOfItem:(EaselNode *)n { return (NSInteger)(n ? n.under : self.nodes).count; }
- (id)outlineView:(NSOutlineView *)v child:(NSInteger)i ofItem:(EaselNode *)n { return (n ? n.under : self.nodes)[(NSUInteger)i]; }
- (BOOL)outlineView:(NSOutlineView *)v isItemExpandable:(EaselNode *)n { return n.under.count > 0; }
- (BOOL)outlineView:(NSOutlineView *)v shouldSelectItem:(EaselNode *)n { return ![n.kind isEqualToString:@"heading"]; }
- (CGFloat)outlineView:(NSOutlineView *)v heightOfRowByItem:(EaselNode *)n {
    return [n.kind isEqualToString:@"heading"] ? 32 : [n.kind isEqualToString:@"home"] ? 30 : [n.kind isEqualToString:@"project"] ? 44 : 26;
}

- (NSView *)outlineView:(NSOutlineView *)v viewForTableColumn:(NSTableColumn *)column item:(EaselNode *)n {
    EaselSidebarCell *cell = [v makeViewWithIdentifier:n.kind owner:self] ?: [[EaselSidebarCell alloc] initWithIdentifier:n.kind];
    [self fill:cell with:n];
    return cell;
}

- (void)fill:(EaselSidebarCell *)cell with:(EaselNode *)n {
    EaselProject *p = [n.kind isEqualToString:@"project"] ? project_of(n.name) : nil;
    cell.textField.stringValue = p ? p.title : n.name;
    cell.branch.stringValue = p.branch ?: @"";
    cell.branch.hidden = p.branch.length == 0;
    cell.badge.stringValue = p.open > 0 ? @(p.open).stringValue : @"";
    cell.badge.hidden = p.open == 0;
    cell.badge.toolTip = p.open == 1 ? @"1 open comment" : [NSString stringWithFormat:@"%ld open comments", (long)p.open];
    cell.badge.accessibilityLabel = cell.badge.toolTip;
}
@end
