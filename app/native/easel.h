// The native side of Easel, split by job. Blood decides; this makes the views, says what the person
// did, and shows what it is told. All of it runs on the main thread.
#pragma once
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

// ---- app.m: the run loop, the menu bar and the server

// Hands one line to Blood, which hears it when the event at hand is done.
void post(NSString *line);
NSString *text_of(const uint8_t *bytes, size_t len);
// Starts the server unless a start is under way.
void start_server(void);
void add_menus(void);

extern NSString *g_state;  // ~/.easel
extern NSString *g_base;   // http://127.0.0.1:4777

// ---- project.m: what Blood said about the projects

extern NSString *const kHome;           // What `g_active` says while Home is on screen.
extern NSArray<NSString *> *g_tabs;     // The open projects, left to right, by id.
extern NSString *g_active;              // The one on screen.

@interface EaselProject : NSObject
@property (nonatomic, copy) NSString *ident, *title, *branch, *when;
@property (nonatomic) NSInteger open;        // Comments nobody has dealt with.
@property (nonatomic, copy) NSString *cover; // When its cover was taken; empty when there is none.
@end

// A part of a project's canvas.
@interface EaselSection : NSObject
@property (nonatomic, copy) NSString *group, *title;
@end

extern NSArray<EaselProject *> *g_projects;
extern NSString *g_problem;         // Why they cannot be listed, or empty.
extern NSString *g_server_problem;  // Why the server did not start, or empty.
extern NSNotificationName const kProjectsChanged;
extern NSNotificationName const kTabsChanged;
extern NSNotificationName const kServerChanged;
EaselProject *project_of(NSString *ident);
// The sections of a project that has a tab.
NSArray<EaselSection *> *sections_of(NSString *ident);

// ---- parts.m: small views used in more than one place

// A one-line label that shows its full text on hover, but only while it is cut.
@interface EaselLabel : NSTextField
@end
EaselLabel *label(NSFont *font, NSColor *color);
// A symbol, a title and a line of text in the middle of an empty area, with a command to copy below.
NSView *message_view(NSString *symbol, NSString *title, NSString *text, NSString *command);
NSColor *ground(void);  // The canvas page's own colour.

// ---- the window and what is in it

@interface EaselSidebar : NSViewController
@end

@interface EaselTabs : NSSegmentedControl
@property (nonatomic, readonly) NSMenuItem *overflow;  // The same as a menu, for a narrow window.
- (void)fit;
@end

@interface EaselHome : NSViewController
@property (nonatomic, readonly) NSCollectionView *grid;
@end

@interface EaselCanvas : NSViewController
@property (nonatomic, readonly) NSView *page;  // What takes the keyboard.
- (void)showProject:(NSString *)ident;
@end

void go_to_section(NSString *title);  // On the canvas on screen.
CGFloat sidebar_width(void);          // 0 while it is hidden.
void point_at_controls(NSWindow *window);
NSString *js_string(NSString *s);

// A web view on one of the server's pages. It keeps trying until the page is there.
@interface EaselPage : NSObject
@property (nonatomic, readonly) WKWebView *view;
@property (nonatomic) NSWindow *hidden;  // Set for the page that draws pictures.
- (instancetype)initWithPath:(NSString *)path;
- (void)load;
- (void)show:(NSString *)ident path:(NSString *)path;
- (void)goToSection:(NSString *)title;
- (void)coverLeft:(CGFloat)left top:(CGFloat)top;
- (void)drop;
@end

// Answers a page's `snap` or `snaps` message: takes the picture, writes it and tells the page.
void snap(WKWebView *view, NSDictionary *message);
