// What is on the canvas, on the right: its sections, in their groups, with how many designs each has.
// A canvas can have a thousand. Rows are made as they scroll into view, and a changed canvas moves
// only the rows that changed.
#import "easel.h"

@interface EaselNode : NSObject
@property (nonatomic, copy) NSString *title;
@property (nonatomic) NSInteger designs;
@property (nonatomic) BOOL group;
@property (nonatomic) NSArray<EaselNode *> *under;
@end

@implementation EaselNode
@end

@interface EaselSectionList : NSOutlineView
@end

@implementation EaselSectionList
- (void)keyDown:(NSEvent *)e {
    if ([e.charactersIgnoringModifiers isEqualToString:@"\r"]) [self sendAction:self.action to:self.target];
    else [super keyDown:e];
}
- (void)resetCursorRects {
    [super resetCursorRects];
    point_at_rows(self);
}
@end

@interface EaselSections () <NSOutlineViewDataSource, NSOutlineViewDelegate, NSSearchFieldDelegate>
@property (nonatomic) EaselSectionList *list;
@property (nonatomic) NSSearchField *search;
@property (nonatomic) NSArray<EaselNode *> *top;
@property (nonatomic) NSMutableDictionary<NSString *, EaselNode *> *known;  // Every row there was, so that one that stays is the same one.
@property (nonatomic) BOOL away;
@property (nonatomic, copy) NSString *project;
@property (nonatomic) NSArray<EaselSection *> *shown;
@end

@implementation EaselSections

- (void)loadView {
    self.list = [EaselSectionList new];
    self.list.style = NSTableViewStyleSourceList;
    self.list.headerView = nil;
    self.list.floatsGroupRows = NO;
    self.list.accessibilityLabel = @"Sections";
    NSTableColumn *column = [[NSTableColumn alloc] initWithIdentifier:@"main"];
    [self.list addTableColumn:column];
    self.list.outlineTableColumn = column;
    self.list.rowHeight = 26;
    self.list.dataSource = self;
    self.list.delegate = self;
    self.list.target = self;
    self.list.action = @selector(choose);
    self.search = [NSSearchField new];
    self.search.placeholderString = @"Filter Sections";
    self.search.delegate = self;
    self.search.controlSize = NSControlSizeLarge;
    NSView *v = [NSView new];
    NSScrollView *scroll = scroll_of(self.list);
    for (NSView *part in @[ self.search, scroll ]) {
        part.translatesAutoresizingMaskIntoConstraints = NO;
        [v addSubview:part];
    }
    NSLayoutGuide *safe = v.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [self.search.topAnchor constraintEqualToAnchor:safe.topAnchor constant:4],
        [self.search.leadingAnchor constraintEqualToAnchor:v.leadingAnchor constant:12], [self.search.trailingAnchor constraintEqualToAnchor:v.trailingAnchor constant:-12],
        [scroll.topAnchor constraintEqualToAnchor:self.search.bottomAnchor constant:6], [scroll.bottomAnchor constraintEqualToAnchor:v.bottomAnchor],
        [scroll.leadingAnchor constraintEqualToAnchor:v.leadingAnchor], [scroll.trailingAnchor constraintEqualToAnchor:v.trailingAnchor],
    ]];
    self.view = v;
    self.away = YES;
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(refresh) name:kSectionsChanged object:nil];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(refresh) name:kTabsChanged object:nil];
}

// Nothing is worked out while the list is away.
- (void)viewWillAppear {
    [super viewWillAppear];
    self.away = NO;
    [self refresh];
}

- (void)viewDidDisappear {
    [super viewDidDisappear];
    self.away = YES;
}

- (void)refresh {
    if (self.away || [g_active isEqualToString:kHome]) return;
    NSArray *now = sections_of(g_active);
    bool same = [g_active isEqualToString:self.project];
    if (same && now == self.shown) return;
    self.shown = now;
    if (!same) {
        self.project = g_active;
        self.known = [NSMutableDictionary new];
        self.search.stringValue = @"";
        [self reload];
    } else if (self.search.stringValue.length) [self reload];
    else [self change];
}

- (void)controlTextDidChange:(NSNotification *)n { [self reload]; }

// The rows for the sections that match the filter. Fills `under` with what belongs in each group,
// and leaves the groups themselves as they are.
- (NSArray<EaselNode *> *)rowsUnder:(NSMapTable<EaselNode *, NSMutableArray<EaselNode *> *> *)under {
    NSString *want = self.search.stringValue;
    NSMutableArray<EaselNode *> *top = [NSMutableArray new];
    NSCountedSet<NSString *> *seen = [NSCountedSet new];
    EaselNode *(^row)(NSString *, NSString *, bool) = ^(NSString *key, NSString *title, bool group) {
        EaselNode *n = self.known[key];
        if (n) return n;
        n = [EaselNode new];
        n.title = title;
        n.group = group;
        n.under = @[];
        return self.known[key] = n;
    };
    for (EaselSection *s in self.shown) {
        if (want.length && ![s.title localizedStandardContainsString:want] && ![s.group localizedStandardContainsString:want]) continue;
        NSString *key = [NSString stringWithFormat:@"%@\t%@", s.group, s.title];
        [seen addObject:key];
        // Two sections may share a title.
        EaselNode *one = row([key stringByAppendingFormat:@"\t%lu", [seen countForObject:key]], s.title, false);
        one.designs = s.designs;
        if (!s.group.length) {
            [top addObject:one];
            continue;
        }
        EaselNode *group = row(s.group, s.group, true);
        NSMutableArray *inside = [under objectForKey:group];
        if (!inside) {
            [under setObject:inside = [NSMutableArray new] forKey:group];
            [top addObject:group];
        }
        [inside addObject:one];
    }
    return top;
}

- (void)reload {
    NSMapTable *under = [NSMapTable strongToStrongObjectsMapTable];
    self.top = [self rowsUnder:under];
    for (EaselNode *g in under) [self put:[under objectForKey:g] in:g];
    [self.list reloadData];
    // A search shows what it found, and a lone group has nothing to choose between.
    if (self.search.stringValue.length || (self.top.count == 1 && self.top[0].group)) for (EaselNode *g in self.top) [self.list expandItem:g];
}

- (void)put:(NSArray<EaselNode *> *)rows in:(EaselNode *)group {
    group.under = rows;
    group.designs = [[rows valueForKeyPath:@"@sum.designs"] integerValue];
}

// Moves only the rows that came or went, and rewrites the numbers of those in view.
- (void)change {
    NSMapTable *under = [NSMapTable strongToStrongObjectsMapTable];
    NSArray *top = [self rowsUnder:under];
    [self.list beginUpdates];
    for (EaselNode *g in under) {
        NSArray *was = g.under;
        bool stays = [self.top containsObject:g];
        [self put:[under objectForKey:g] in:g];
        if (stays) [self from:was to:g.under in:g];
    }
    NSArray *was = self.top;
    self.top = top;
    [self from:was to:top in:nil];
    [self.list endUpdates];
    [self.list enumerateAvailableRowViewsUsingBlock:^(NSTableRowView *view, NSInteger i) {
        EaselCell *cell = [view viewAtColumn:0];
        if (cell) [self fill:cell with:[self.list itemAtRow:i]];
    }];
}

- (void)from:(NSArray *)was to:(NSArray *)now in:(EaselNode *)group {
    NSOrderedCollectionDifference *moved = [now differenceFromArray:was];
    NSMutableIndexSet *gone = [NSMutableIndexSet new], *came = [NSMutableIndexSet new];
    for (NSOrderedCollectionChange *c in moved.removals) [gone addIndex:c.index];
    for (NSOrderedCollectionChange *c in moved.insertions) [came addIndex:c.index];
    if (gone.count) [self.list removeItemsAtIndexes:gone inParent:group withAnimation:NSTableViewAnimationEffectNone];
    if (came.count) [self.list insertItemsAtIndexes:came inParent:group withAnimation:NSTableViewAnimationEffectNone];
}

- (void)choose {
    EaselNode *n = [self.list itemAtRow:self.list.clickedRow >= 0 ? self.list.clickedRow : self.list.selectedRow];
    if (!n) return;
    if (!n.group) return go_to_section(n.title);
    id list = self.list.animator;
    [self.list isItemExpanded:n] ? [list collapseItem:n] : [list expandItem:n];
}

- (NSInteger)outlineView:(NSOutlineView *)v numberOfChildrenOfItem:(EaselNode *)n { return (NSInteger)(n ? n.under : self.top).count; }
- (id)outlineView:(NSOutlineView *)v child:(NSInteger)i ofItem:(EaselNode *)n { return (n ? n.under : self.top)[(NSUInteger)i]; }
- (BOOL)outlineView:(NSOutlineView *)v isItemExpandable:(EaselNode *)n { return n.group; }

- (NSView *)outlineView:(NSOutlineView *)v viewForTableColumn:(NSTableColumn *)column item:(EaselNode *)n {
    NSString *symbol = n.group ? @"folder" : @"rectangle.split.3x1";
    EaselCell *cell = [v makeViewWithIdentifier:symbol owner:self] ?: [[EaselCell alloc] initWithSymbol:symbol twoLines:NO];
    [self fill:cell with:n];
    return cell;
}

- (void)fill:(EaselCell *)cell with:(EaselNode *)n {
    [cell show:n.title below:@"" count:n.designs means:n.designs == 1 ? @"1 design" : [NSString stringWithFormat:@"%ld designs", (long)n.designs]];
}
@end
