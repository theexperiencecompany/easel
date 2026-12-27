// Small views used in more than one place.
#import "easel.h"

@implementation EaselLabel
- (void)layout {
    [super layout];
    bool cut = [self.cell cellSizeForBounds:NSMakeRect(0, 0, CGFLOAT_MAX, CGFLOAT_MAX)].width > NSWidth(self.bounds) + 0.5;
    NSString *tip = cut ? self.stringValue : nil;
    if (tip != self.toolTip && ![tip isEqualToString:self.toolTip]) self.toolTip = tip;
}
@end

EaselLabel *label(NSFont *font, NSColor *color) {
    EaselLabel *l = [EaselLabel labelWithString:@""];
    l.font = font;
    l.textColor = color;
    l.lineBreakMode = NSLineBreakByTruncatingTail;
    l.translatesAutoresizingMaskIntoConstraints = NO;
    [l setContentCompressionResistancePriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
    return l;
}

NSColor *fresh(void) { return [NSColor colorWithSRGBRed:0x5f / 255.0 green:0xd2 / 255.0 blue:0x7f / 255.0 alpha:1]; }

// The same grey as `--ground` in server/runtime/ground.css, which owns it.
NSColor *ground(void) { return [NSColor colorWithSRGBRed:0x1c / 255.0 green:0x1c / 255.0 blue:0x1e / 255.0 alpha:1]; }

NSView *message_view(NSString *symbol, NSString *title, NSString *text, NSString *command) {
    NSImageView *icon = [NSImageView imageViewWithImage:[NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil]];
    icon.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:44 weight:NSFontWeightRegular];
    icon.contentTintColor = NSColor.tertiaryLabelColor;
    NSTextField *head = [NSTextField labelWithString:title];
    head.font = [NSFont systemFontOfSize:22 weight:NSFontWeightBold];
    NSTextField *body = [NSTextField wrappingLabelWithString:text];
    body.font = [NSFont preferredFontForTextStyle:NSFontTextStyleBody options:@{}];
    body.textColor = NSColor.secondaryLabelColor;
    body.alignment = NSTextAlignmentCenter;
    body.selectable = YES;
    [body.widthAnchor constraintLessThanOrEqualToConstant:420].active = YES;
    NSStackView *stack = [NSStackView stackViewWithViews:@[ icon, head, body ]];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.spacing = 8;
    [stack setCustomSpacing:14 afterView:icon];
    if (command) {
        NSTextField *run = [NSTextField labelWithString:command];
        run.font = [NSFont monospacedSystemFontOfSize:13 weight:NSFontWeightRegular];
        run.selectable = YES;
        [stack addArrangedSubview:run];
        [stack setCustomSpacing:12 afterView:body];
    }
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    return stack;
}

// ---- lists

@implementation EaselCell {
    NSImageView *_dot;
}

- (instancetype)initHeading {
    self = [super initWithFrame:NSZeroRect];
    self.identifier = @"heading";
    EaselLabel *title = label([NSFont systemFontOfSize:11 weight:NSFontWeightBold], NSColor.secondaryLabelColor);
    self.textField = title;
    [self fillWith:[NSStackView stackViewWithViews:@[ title ]]];
    return self;
}

- (instancetype)initWithSymbol:(NSString *)symbol twoLines:(BOOL)two {
    self = [super initWithFrame:NSZeroRect];
    self.identifier = symbol;
    EaselLabel *title = label([NSFont systemFontOfSize:13], NSColor.labelColor);
    self.textField = title;
    NSStackView *words = [NSStackView stackViewWithViews:@[ title ]];
    words.orientation = NSUserInterfaceLayoutOrientationVertical;
    words.alignment = NSLayoutAttributeLeading;
    words.spacing = 1;
    [words setHuggingPriority:NSLayoutPriorityDefaultLow - 1 forOrientation:NSLayoutConstraintOrientationHorizontal];
    if (two) {
        _below = label([NSFont systemFontOfSize:11], NSColor.secondaryLabelColor);
        [words addArrangedSubview:_below];
    }
    NSImageView *icon = [NSImageView imageViewWithImage:[NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil]];
    icon.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:two ? 14 : 13 weight:NSFontWeightRegular];
    [icon.widthAnchor constraintEqualToConstant:20].active = YES;
    self.imageView = icon;
    _count = [NSTextField labelWithString:@""];
    _count.font = [NSFont monospacedDigitSystemFontOfSize:12 weight:NSFontWeightRegular];
    _count.textColor = NSColor.secondaryLabelColor;
    [_count setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
    _dot = [NSImageView imageViewWithImage:[NSImage imageWithSystemSymbolName:@"circle.fill" accessibilityDescription:@"Changed"]];
    _dot.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:7 weight:NSFontWeightRegular];
    _dot.contentTintColor = fresh();
    _dot.toolTip = @"Changed since you last looked";
    _dot.hidden = YES;
    NSStackView *row = [NSStackView stackViewWithViews:@[ icon, words, _dot, _count ]];
    row.spacing = 7;
    [self fillWith:row];
    return self;
}

- (void)fillWith:(NSStackView *)row {
    row.translatesAutoresizingMaskIntoConstraints = NO;
    [self addSubview:row];
    [NSLayoutConstraint activateConstraints:@[
        [row.leadingAnchor constraintEqualToAnchor:self.leadingAnchor constant:2], [row.trailingAnchor constraintEqualToAnchor:self.trailingAnchor constant:-4],
        [row.centerYAnchor constraintEqualToAnchor:self.centerYAnchor],
    ]];
}

- (void)show:(NSString *)title below:(NSString *)below count:(NSInteger)count means:(NSString *)means {
    self.textField.stringValue = title;
    self.below.stringValue = below;
    self.below.hidden = below.length == 0;
    self.count.stringValue = @(count).stringValue;
    self.count.hidden = count == 0;
    self.count.toolTip = self.count.accessibilityLabel = means;
}

- (BOOL)news { return _dot && !_dot.hidden; }
- (void)setNews:(BOOL)news { _dot.hidden = !news; }
@end

@implementation EaselList

- (instancetype)init {
    self = [super init];
    self.style = NSTableViewStyleSourceList;
    self.headerView = nil;
    self.floatsGroupRows = NO;
    NSTableColumn *column = [[NSTableColumn alloc] initWithIdentifier:@"main"];
    [self addTableColumn:column];
    return self;
}

- (void)keyDown:(NSEvent *)e {
    if ([e.charactersIgnoringModifiers isEqualToString:@"\r"]) [self sendAction:self.action to:self.target];
    else [super keyDown:e];
}

- (NSMenu *)menuForEvent:(NSEvent *)e {
    NSInteger row = [self rowAtPoint:[self convertPoint:e.locationInWindow fromView:nil]];
    return row >= 0 && self.menuForRow ? self.menuForRow(row) : nil;
}

- (void)resetCursorRects {
    [super resetCursorRects];
    point_at_rows(self);
}
@end

@interface EaselProjectMenu : NSObject
@end

@implementation EaselProjectMenu
- (void)open:(NSMenuItem *)i { post([@"open " stringByAppendingString:i.representedObject]); }
- (void)pin:(NSMenuItem *)i { post([(project_of(i.representedObject).pinned ? @"unpin " : @"pin ") stringByAppendingString:i.representedObject]); }

- (void)rename:(NSMenuItem *)i {
    NSString *ident = i.representedObject;
    NSAlert *ask = [NSAlert new];
    ask.messageText = [NSString stringWithFormat:@"Rename “%@”", project_of(ident).title];
    ask.informativeText = @"Agents find it as before: its folder keeps its name.";
    NSTextField *name = [NSTextField textFieldWithString:project_of(ident).title];
    name.frame = NSMakeRect(0, 0, 260, 24);
    ask.accessoryView = name;
    ask.window.initialFirstResponder = name;
    [ask addButtonWithTitle:@"Rename"];
    [ask addButtonWithTitle:@"Cancel"];
    [ask beginSheetModalForWindow:NSApp.mainWindow ?: NSApp.windows.firstObject completionHandler:^(NSModalResponse answer) {
        if (answer == NSAlertFirstButtonReturn) post([NSString stringWithFormat:@"rename %@ %@", ident, name.stringValue]);
    }];
}

- (void)reveal:(NSMenuItem *)i { post([@"reveal " stringByAppendingString:i.representedObject]); }

- (void)remove:(NSMenuItem *)i {
    NSString *ident = i.representedObject;
    NSAlert *ask = [NSAlert new];
    ask.messageText = [NSString stringWithFormat:@"Remove “%@”?", project_of(ident).title];
    ask.informativeText = @"Its designs go to the Trash. Your app’s own code is not touched.";
    [ask addButtonWithTitle:@"Move to Trash"].hasDestructiveAction = YES;
    [ask addButtonWithTitle:@"Cancel"];
    [ask beginSheetModalForWindow:NSApp.mainWindow ?: NSApp.windows.firstObject completionHandler:^(NSModalResponse answer) {
        if (answer == NSAlertFirstButtonReturn) post([@"remove " stringByAppendingString:ident]);
    }];
}
@end

NSMenu *project_menu(NSString *ident) {
    static EaselProjectMenu *does;
    does = does ?: [EaselProjectMenu new];
    EaselProject *p = project_of(ident);
    if (!p) return nil;
    NSMenu *menu = [NSMenu new];
    void (^add)(NSString *, NSString *, SEL) = ^(NSString *title, NSString *symbol, SEL action) {
        NSMenuItem *i = [menu addItemWithTitle:title action:action keyEquivalent:@""];
        i.target = does;
        i.representedObject = ident;
        i.image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil];
    };
    add(@"Open", @"rectangle.on.rectangle", @selector(open:));
    add(p.pinned ? @"Unpin" : @"Pin to Top", p.pinned ? @"pin.slash" : @"pin", @selector(pin:));
    add(@"Rename…", @"pencil", @selector(rename:));
    add(@"Show in Finder", @"folder", @selector(reveal:));
    [menu addItem:NSMenuItem.separatorItem];
    add(@"Remove…", @"trash", @selector(remove:));
    return menu;
}

void point_at_rows(NSTableView *list) {
    NSRange rows = [list rowsInRect:list.visibleRect];
    for (NSUInteger i = rows.location; i < NSMaxRange(rows); i++) {
        NSView *cell = [list viewAtColumn:0 row:(NSInteger)i makeIfNecessary:NO];
        if (cell && ![cell.identifier isEqualToString:@"heading"]) [list addCursorRect:[list rectOfRow:(NSInteger)i] cursor:NSCursor.pointingHandCursor];
    }
}

NSScrollView *scroll_of(NSView *document) {
    NSScrollView *scroll = [NSScrollView new];
    scroll.drawsBackground = NO;
    scroll.hasVerticalScroller = YES;
    scroll.autohidesScrollers = YES;
    scroll.documentView = document;
    return scroll;
}
