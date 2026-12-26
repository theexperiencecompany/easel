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

NSColor *ground(void) { return [NSColor colorWithSRGBRed:0x16 / 255.0 green:0x16 / 255.0 blue:0x18 / 255.0 alpha:1]; }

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
