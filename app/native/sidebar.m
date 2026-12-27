// The projects, on the left.
#import "easel.h"

static NSString *const kHeading = @"heading";
static NSString *const kMark = @"\n";  // Begins the row of a heading, which no project's id can.
static bool is_heading(NSString *row) { return [row hasPrefix:kMark]; }

@interface EaselSidebar () <NSTableViewDataSource, NSTableViewDelegate>
@property (nonatomic) EaselList *list;
@property (nonatomic) NSArray<NSString *> *rows;  // Home, then headings, each with the ids of its projects below.
@end

@implementation EaselSidebar

- (void)loadView {
    self.list = [EaselList new];
    self.list.accessibilityLabel = @"Projects";
    self.list.dataSource = self;
    self.list.delegate = self;
    self.list.target = self;
    self.list.action = @selector(choose);
    __weak EaselSidebar *me = self;
    self.list.menuForRow = ^(NSInteger row) { return project_menu(me.rows[(NSUInteger)row]); };
    self.view = scroll_of(self.list);
    for (NSNotificationName name in @[ kProjectsChanged, kTabsChanged ]) {
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(reload) name:name object:nil];
    }
    [self reload];
}

- (void)reload {
    NSMutableArray *rows = [NSMutableArray arrayWithObject:kHome];
    // They come with the pinned and then the last changed first, and so do the headings.
    NSMutableOrderedSet<NSString *> *places = [NSMutableOrderedSet new];
    for (EaselProject *p in g_projects) [places addObject:p.pinned ? @"Pinned" : p.place];
    for (NSString *place in places) {
        [rows addObject:[kMark stringByAppendingString:place]];
        for (EaselProject *p in g_projects) if ([p.pinned ? @"Pinned" : p.place isEqualToString:place]) [rows addObject:p.ident];
    }
    if ([rows isEqualToArray:self.rows]) {
        // Same rows: change their words in place, so nothing blinks.
        [self.list enumerateAvailableRowViewsUsingBlock:^(NSTableRowView *view, NSInteger row) {
            EaselCell *cell = [view viewAtColumn:0];
            if (cell) [self fill:cell with:self.rows[(NSUInteger)row]];
        }];
    } else {
        self.rows = rows;
        [self.list reloadData];
    }
    NSUInteger now = [rows indexOfObject:g_active];
    if (now != NSNotFound) [self.list selectRowIndexes:[NSIndexSet indexSetWithIndex:now] byExtendingSelection:NO];
}

- (void)choose {
    NSInteger row = self.list.selectedRow;
    if (row >= 0 && ![self.rows[(NSUInteger)row] isEqualToString:g_active]) post([@"open " stringByAppendingString:self.rows[(NSUInteger)row]]);
}

- (NSInteger)numberOfRowsInTableView:(NSTableView *)v { return (NSInteger)self.rows.count; }
- (BOOL)tableView:(NSTableView *)v shouldSelectRow:(NSInteger)row { return !is_heading(self.rows[(NSUInteger)row]); }
- (CGFloat)tableView:(NSTableView *)v heightOfRow:(NSInteger)row {
    return is_heading(self.rows[(NSUInteger)row]) ? 32 : 30;
}

- (NSView *)tableView:(NSTableView *)v viewForTableColumn:(NSTableColumn *)column row:(NSInteger)row {
    NSString *name = self.rows[(NSUInteger)row];
    NSUserInterfaceItemIdentifier kind = is_heading(name) ? kHeading : [name isEqualToString:kHome] ? @"house" : @"rectangle.on.rectangle";
    EaselCell *cell = [v makeViewWithIdentifier:kind owner:self] ?: is_heading(name) ? [[EaselCell alloc] initHeading] : [[EaselCell alloc] initWithSymbol:kind twoLines:NO];
    [self fill:cell with:name];
    return cell;
}

- (void)fill:(EaselCell *)cell with:(NSString *)name {
    EaselProject *p = project_of(name);
    if (!p) {
        cell.textField.stringValue = is_heading(name) ? [name substringFromIndex:1] : @"Home";
        return;
    }
    NSString *open = p.open == 0 ? @"" : p.open == 1 ? @"1 open comment" : [NSString stringWithFormat:@"%ld open comments", (long)p.open];
    [cell show:p.title below:@"" count:p.open means:open];
    cell.news = p.news;
}
@end
