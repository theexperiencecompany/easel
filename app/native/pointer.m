// The pointing hand over whatever a click does something to.
#import "easel.h"

// Toolbar buttons are AppKit's own and give no way in, so the title bar as a whole is watched.
@interface EaselPointer : NSResponder
@property (nonatomic, weak) NSWindow *window;
@property (nonatomic) BOOL hand;
@end

@implementation EaselPointer
- (void)mouseMoved:(NSEvent *)e {
    NSView *frame = self.window.contentView.superview;
    NSView *v = e.locationInWindow.y > NSMaxY(self.window.contentLayoutRect) ? [frame hitTest:[frame.superview ?: frame convertPoint:e.locationInWindow fromView:nil]] : nil;
    while (v && ![v isKindOfClass:NSButton.class] && ![v isKindOfClass:NSSegmentedControl.class]) v = v.superview;
    // The traffic lights keep the arrow they have everywhere.
    bool light = false;
    for (NSWindowButton b = NSWindowCloseButton; b <= NSWindowZoomButton; b++) light |= v && v == [self.window standardWindowButton:b];
    bool hand = v && !light && [(NSControl *)v isEnabled];
    if (hand) [NSCursor.pointingHandCursor set];
    else if (self.hand) [NSCursor.arrowCursor set];
    self.hand = hand;
}
- (void)mouseExited:(NSEvent *)e {
    if (self.hand) [NSCursor.arrowCursor set];
    self.hand = NO;
}
- (void)cursorUpdate:(NSEvent *)e { [self mouseMoved:e]; }
@end

void point_at_controls(NSWindow *window) {
    static EaselPointer *pointer;
    pointer = [EaselPointer new];
    pointer.window = window;
    NSView *frame = window.contentView.superview;
    [frame addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited | NSTrackingCursorUpdate | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect
          owner:pointer userInfo:nil]];
}
