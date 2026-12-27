// Finds a project, a section or a design by name, in every project there is. Command K.
#import "easel.h"

static const NSUInteger kMost = 80;  // Rows. Who wants more types another letter.
static const CGFloat kWide = 600, kField = 52, kRow = 44, kRowsShown = 9;

typedef NS_ENUM(NSInteger, EaselKind) { kProject, kSection, kDesign };

@interface EaselFound : NSObject
@property (nonatomic) EaselKind kind;
@property (nonatomic, copy) NSString *title, *below, *ident, *name;
@property (nonatomic, copy) NSString *words;  // All that is looked through.
@end
@implementation EaselFound
@end

// What a canvas has, read again only after it was saved: a big one has thousands of designs.
@interface EaselContents : NSObject
@property (nonatomic) NSDate *at;
@property (nonatomic) NSArray<EaselFound *> *all;
@end
@implementation EaselContents
@end

static NSDictionary *dictionary(id v) { return [v isKindOfClass:NSDictionary.class] ? v : @{}; }
static NSArray *array(id v) { return [v isKindOfClass:NSArray.class] ? v : @[]; }
static NSString *string(id v) { return [v isKindOfClass:NSString.class] ? v : @""; }

static NSArray<EaselFound *> *contents_of(NSString *ident, NSString *title, NSData *text) {
    NSDictionary *canvas = dictionary([NSJSONSerialization JSONObjectWithData:text options:0 error:nil]), *frames = dictionary(canvas[@"frames"]);
    NSMutableArray *out = [NSMutableArray new];
    EaselFound *(^add)(EaselKind, NSString *, NSString *, NSString *, NSString *) = ^(EaselKind kind, NSString *name, NSString *shown, NSString *below, NSString *more) {
        EaselFound *f = [EaselFound new];
        f.kind = kind;
        f.ident = ident;
        f.name = name;
        f.title = shown;
        f.below = below;
        f.words = [NSString stringWithFormat:@"%@ %@ %@", shown, below, more];
        [out addObject:f];
        return f;
    };
    for (id one in array(canvas[@"sections"])) {
        NSDictionary *section = dictionary(one);
        NSString *name = string(section[@"title"]), *group = string(section[@"group"]);
        NSString *where = group.length ? [NSString stringWithFormat:@"%@ › %@", title, group] : title;
        add(kSection, name, name, where, @"");
        for (id column in array(section[@"columns"])) for (id frame in array(column)) {
            NSString *label = string(dictionary(frames[string(frame)])[@"label"]);
            add(kDesign, string(frame), label.length ? label : string(frame), [NSString stringWithFormat:@"%@ › %@", where, name], string(frame));
        }
    }
    return out;
}

@interface EaselSearch : NSPanel <NSTextFieldDelegate, NSTableViewDataSource, NSTableViewDelegate, NSWindowDelegate>
@property (nonatomic) NSTextField *field;
@property (nonatomic) EaselList *list;
@property (nonatomic) NSTextField *none;
@property (nonatomic) NSArray<EaselFound *> *found;
@property (nonatomic) NSMutableDictionary<NSString *, EaselContents *> *known;
@property (nonatomic) NSUInteger asked;
@end

@implementation EaselSearch

- (instancetype)init {
    self = [super initWithContentRect:NSMakeRect(0, 0, kWide, kField) styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:YES];
    self.opaque = NO;
    self.backgroundColor = NSColor.clearColor;
    self.hasShadow = YES;
    self.delegate = self;
    self.known = [NSMutableDictionary new];
    NSView *back = [NSView new];
    back.wantsLayer = YES;
    // As the comment bar and the status over a canvas.
    back.layer.backgroundColor = [NSColor colorWithSRGBRed:44 / 255.0 green:44 / 255.0 blue:48 / 255.0 alpha:0.98].CGColor;
    back.layer.cornerRadius = 20;
    back.layer.cornerCurve = kCACornerCurveContinuous;
    back.layer.masksToBounds = YES;
    back.layer.borderWidth = 1;
    back.layer.borderColor = [NSColor colorWithWhite:1 alpha:0.1].CGColor;
    self.contentView = back;
    NSImageView *icon = [NSImageView imageViewWithImage:[NSImage imageWithSystemSymbolName:@"magnifyingglass" accessibilityDescription:nil]];
    icon.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:17 weight:NSFontWeightRegular];
    icon.contentTintColor = NSColor.secondaryLabelColor;
    self.field = [NSTextField new];
    self.field.bordered = NO;
    self.field.drawsBackground = NO;
    self.field.focusRingType = NSFocusRingTypeNone;
    self.field.font = [NSFont systemFontOfSize:19];
    self.field.placeholderString = @"Find a project, section or design";
    self.field.accessibilityLabel = self.field.placeholderString;
    self.field.delegate = self;
    self.list = [EaselList new];
    self.list.rowHeight = kRow;
    self.list.style = NSTableViewStyleInset;
    self.list.backgroundColor = NSColor.clearColor;
    self.list.dataSource = self;
    self.list.delegate = self;
    self.list.target = self;
    self.list.action = @selector(go);
    // The keyboard stays in the field, and the arrows move the choice from there.
    self.list.refusesFirstResponder = YES;
    self.none = [NSTextField labelWithString:@"Nothing by that name"];
    self.none.textColor = NSColor.secondaryLabelColor;
    self.none.hidden = YES;
    NSScrollView *scroll = scroll_of(self.list);
    for (NSView *part in @[ icon, self.field, scroll, self.none ]) {
        part.translatesAutoresizingMaskIntoConstraints = NO;
        [back addSubview:part];
    }
    [NSLayoutConstraint activateConstraints:@[
        [icon.leadingAnchor constraintEqualToAnchor:back.leadingAnchor constant:18], [icon.centerYAnchor constraintEqualToAnchor:back.topAnchor constant:kField / 2],
        [self.field.leadingAnchor constraintEqualToAnchor:icon.trailingAnchor constant:10], [self.field.trailingAnchor constraintEqualToAnchor:back.trailingAnchor constant:-18],
        [self.field.centerYAnchor constraintEqualToAnchor:icon.centerYAnchor],
        [scroll.topAnchor constraintEqualToAnchor:back.topAnchor constant:kField], [scroll.bottomAnchor constraintEqualToAnchor:back.bottomAnchor constant:-6],
        [scroll.leadingAnchor constraintEqualToAnchor:back.leadingAnchor], [scroll.trailingAnchor constraintEqualToAnchor:back.trailingAnchor],
        [self.none.centerXAnchor constraintEqualToAnchor:back.centerXAnchor], [self.none.centerYAnchor constraintEqualToAnchor:back.topAnchor constant:kField + kRow / 2],
    ]];
    return self;
}

- (BOOL)canBecomeKeyWindow { return YES; }

- (void)openOver:(NSWindow *)window {
    self.field.stringValue = @"";
    [self find];
    if (!self.parentWindow) [window addChildWindow:self ordered:NSWindowAbove];
    [self makeKeyAndOrderFront:nil];
    [self makeFirstResponder:self.field];
}

- (void)away {
    NSWindow *window = self.parentWindow;
    [window removeChildWindow:self];
    [self orderOut:nil];
    [window makeKeyWindow];
}
- (void)windowDidResignKey:(NSNotification *)n { if (self.visible) [self away]; }

// As tall as what was found, with its top staying where it is.
- (void)fit {
    const NSRect over = self.parentWindow ? self.parentWindow.frame : NSApp.mainWindow.frame;
    const bool typed = self.field.stringValue.length > 0;
    const CGFloat rows = self.found.count ? MIN((CGFloat)self.found.count, kRowsShown) : typed ? 1 : 0, high = kField + (rows ? rows * (kRow + self.list.intercellSpacing.height) + 14 : 0);
    [self setFrame:NSMakeRect(round(NSMidX(over) - kWide / 2), round(NSMaxY(over) - MIN(140, NSHeight(over) * 0.16) - high), kWide, high) display:YES];
    self.none.hidden = self.found.count > 0 || !typed;
}

// How well it fits, or 0 when a word is missing: its name begins with what was typed, or a word of it does, or it is somewhere.
static int fit_of(EaselFound *f, NSArray<NSString *> *words) {
    const NSStringCompareOptions loose = NSCaseInsensitiveSearch | NSDiacriticInsensitiveSearch;
    int score = 1;
    for (NSString *word in words) {
        const NSRange at = [f.title rangeOfString:word options:loose];
        if (at.location == NSNotFound) {
            if ([f.words rangeOfString:word options:loose].location == NSNotFound) return 0;
        } else score += at.location == 0 ? 40 : ![NSCharacterSet.alphanumericCharacterSet characterIsMember:[f.title characterAtIndex:at.location - 1]] ? 20 : 8;
    }
    // Of two that begin the same, the shorter is meant.
    return score * 100 - (int)MIN(f.title.length, 90);
}

- (void)find {
    NSMutableArray *words = [NSMutableArray new];
    for (NSString *w in [self.field.stringValue componentsSeparatedByCharactersInSet:NSCharacterSet.whitespaceCharacterSet]) if (w.length) [words addObject:w];
    NSMutableArray<EaselFound *> *projects = [NSMutableArray new];
    NSMutableArray<NSString *> *files = [NSMutableArray new];
    for (EaselProject *p in g_projects) {
        EaselFound *f = [EaselFound new];
        f.kind = kProject;
        f.ident = p.ident;
        f.title = p.title;
        f.below = p.place;
        f.words = [NSString stringWithFormat:@"%@ %@", p.title, p.branch];
        [projects addObject:f];
        [files addObject:[p.dir stringByAppendingPathComponent:@"canvas.json"]];
    }
    const NSUInteger asked = ++self.asked;
    if (!words.count) return [self show:projects];
    NSMutableDictionary *known = self.known;
    NSString *here = g_active;
    static dispatch_queue_t queue;
    if (!queue) queue = dispatch_queue_create("easel.search", dispatch_queue_attr_make_with_qos_class(NULL, QOS_CLASS_USER_INITIATED, 0));
    dispatch_async(queue, ^{
        NSMutableArray<NSArray *> *hits = [NSMutableArray new];
        void (^weigh)(EaselFound *) = ^(EaselFound *f) {
            const int fit = fit_of(f, words);
            // What is on screen is meant first, and a whole project before what is in one.
            if (fit) [hits addObject:@[ @(fit + ([f.ident isEqualToString:here] ? 900 : 0) + (f.kind == kProject ? 600 : f.kind == kSection ? 300 : 0)), f ]];
        };
        for (NSUInteger i = 0; i < projects.count; i++) {
            if (asked != self.asked) return;
            weigh(projects[i]);
            NSDate *at = [NSFileManager.defaultManager attributesOfItemAtPath:files[i] error:nil].fileModificationDate;
            EaselContents *c = known[projects[i].ident];
            if (!c || ![c.at isEqual:at]) {
                c = [EaselContents new];
                c.at = at;
                NSData *text = [NSData dataWithContentsOfFile:files[i]];
                c.all = text ? contents_of(projects[i].ident, projects[i].title, text) : @[];
                known[projects[i].ident] = c;
            }
            for (EaselFound *f in c.all) weigh(f);
        }
        [hits sortWithOptions:NSSortStable usingComparator:^(NSArray *a, NSArray *b) { return [b[0] compare:a[0]]; }];
        NSMutableArray *best = [NSMutableArray new];
        for (NSArray *hit in hits) if (best.count < kMost) [best addObject:hit[1]];
        dispatch_async(dispatch_get_main_queue(), ^{ if (asked == self.asked) [self show:best]; });
    });
}

- (void)show:(NSArray<EaselFound *> *)found {
    self.found = found;
    [self.list reloadData];
    if (found.count) [self choose:0];
    [self fit];
}

- (void)choose:(NSInteger)row {
    if (!self.found.count) return;
    row = MAX(0, MIN(row, (NSInteger)self.found.count - 1));
    [self.list selectRowIndexes:[NSIndexSet indexSetWithIndex:(NSUInteger)row] byExtendingSelection:NO];
    [self.list scrollRowToVisible:row];
}

- (void)go {
    const NSInteger row = self.list.clickedRow >= 0 && NSApp.currentEvent.type == NSEventTypeLeftMouseUp ? self.list.clickedRow : self.list.selectedRow;
    if (row < 0 || row >= (NSInteger)self.found.count) return;
    EaselFound *f = self.found[(NSUInteger)row];
    [self away];
    go_to(f.ident, f.kind == kDesign ? f.name : nil, f.kind == kSection ? f.name : nil);
}

- (void)controlTextDidChange:(NSNotification *)n { [self find]; }
- (BOOL)control:(NSControl *)c textView:(NSTextView *)v doCommandBySelector:(SEL)what {
    if (what == @selector(moveDown:)) [self choose:self.list.selectedRow + 1];
    else if (what == @selector(moveUp:)) [self choose:self.list.selectedRow - 1];
    else if (what == @selector(insertNewline:)) [self go];
    else if (what == @selector(cancelOperation:)) [self away];
    else return NO;
    return YES;
}

- (NSInteger)numberOfRowsInTableView:(NSTableView *)v { return (NSInteger)self.found.count; }
- (NSView *)tableView:(NSTableView *)v viewForTableColumn:(NSTableColumn *)column row:(NSInteger)row {
    EaselFound *f = self.found[(NSUInteger)row];
    NSString *symbol = f.kind == kProject ? @"rectangle.on.rectangle" : f.kind == kSection ? @"rectangle.split.3x1" : @"rectangle.portrait";
    EaselCell *cell = [v makeViewWithIdentifier:symbol owner:self] ?: [[EaselCell alloc] initWithSymbol:symbol twoLines:YES];
    [cell show:f.title below:f.below count:0 means:@""];
    return cell;
}
@end

void search(NSWindow *over) {
    static EaselSearch *panel;
    panel = panel ?: [EaselSearch new];
    if (panel.visible) [panel away];
    else [panel openOver:over];
}
