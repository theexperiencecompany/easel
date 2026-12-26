// The pointing hand over whatever a click does something to.
#import "easel.h"

// Toolbar buttons are AppKit's own and give no way in, so the title bar as a whole is watched.
@interface NSView (ToolbarItemViewer)
- (NSToolbarItem *)item;
@end

@interface EaselPointer : NSResponder
@property (nonatomic, weak) NSWindow *window;
@property (nonatomic) BOOL hand;
@end

@implementation EaselPointer
- (void)mouseMoved:(NSEvent *)e {
    NSView *frame = self.window.contentView.superview;
    NSView *v = e.locationInWindow.y > NSMaxY(self.window.contentLayoutRect) ? [frame hitTest:[frame.superview ?: frame convertPoint:e.locationInWindow fromView:nil]] : nil;
    bool hand = false;
    for (; v && v != frame; v = v.superview) {
        // The traffic lights keep the arrow they have everywhere.
        if ([v isKindOfClass:NSControl.class]) {
            bool light = false;
            for (NSWindowButton b = NSWindowCloseButton; b <= NSWindowZoomButton; b++) light |= v == [self.window standardWindowButton:b];
            hand = !light && [(NSControl *)v isEnabled] && ![v isKindOfClass:NSTextField.class];
            break;
        }
        // What AppKit wraps each toolbar item in. A gap between items is one too, with nothing to do.
        if ([v respondsToSelector:@selector(item)]) {
            NSToolbarItem *item = [v item];
            hand = [item isKindOfClass:NSToolbarItem.class] && (item.view || item.action) && item.enabled;
            break;
        }
    }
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
