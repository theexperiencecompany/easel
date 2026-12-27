// The projects, on the left.
#import "easel.h"

static NSString *const kHeading = @"heading";

@interface EaselSidebar () <NSTableViewDataSource, NSTableViewDelegate>
@property (nonatomic) EaselList *list;
@property (nonatomic) NSArray<NSString *> *rows;  // Home, the heading, then project ids.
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
    if (g_projects.count) [rows addObject:kHeading];
    for (EaselProject *p in g_projects) [rows addObject:p.ident];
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
- (BOOL)tableView:(NSTableView *)v shouldSelectRow:(NSInteger)row { return self.rows[(NSUInteger)row] != kHeading; }
- (CGFloat)tableView:(NSTableView *)v heightOfRow:(NSInteger)row {
    NSString *name = self.rows[(NSUInteger)row];
    return name == kHeading ? 32 : [name isEqualToString:kHome] ? 30 : 44;
}

- (NSView *)tableView:(NSTableView *)v viewForTableColumn:(NSTableColumn *)column row:(NSInteger)row {
    NSString *name = self.rows[(NSUInteger)row];
    NSUserInterfaceItemIdentifier kind = name == kHeading ? kHeading : [name isEqualToString:kHome] ? @"house" : @"rectangle.on.rectangle";
    EaselCell *cell = [v makeViewWithIdentifier:kind owner:self] ?: name == kHeading ? [[EaselCell alloc] initHeading]
        : [[EaselCell alloc] initWithSymbol:kind twoLines:![name isEqualToString:kHome]];
    [self fill:cell with:name];
    return cell;
}

- (void)fill:(EaselCell *)cell with:(NSString *)name {
    EaselProject *p = project_of(name);
    if (!p) {
        cell.textField.stringValue = name == kHeading ? @"Projects" : @"Home";
        return;
    }
    NSString *open = p.open == 0 ? @"" : p.open == 1 ? @"1 open comment" : [NSString stringWithFormat:@"%ld open comments", (long)p.open];
    [cell show:p.title below:p.branch count:p.open means:open];
}
@end
