// The native side of Easel, split by job. Blood decides; this makes the views, says what the person
// did, and shows what it is told. All of it runs on the main thread.
#pragma once
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

// ---- app.m: the run loop, the menu bar and the server

// Hands one line to Blood, which hears it when the event at hand is done.
void post(NSString *line);
// Adds a line to ~/.easel/app.log.
void note(NSString *line);
void later(NSTimeInterval seconds, dispatch_block_t block);
NSString *text_of(const uint8_t *bytes, size_t len);
// Starts the server unless a start is under way.
void start_server(void);
// Starts it if it does not answer, and says so with `kServerGone`.
void check_server(void);
void add_menus(void);

extern NSString *g_state;  // ~/.easel
extern NSString *g_base;   // http://127.0.0.1:4777

// ---- project.m: what Blood said about the projects

extern NSString *const kHome;           // What `g_active` says while Home is on screen.
extern NSArray<NSString *> *g_tabs;     // The open projects, left to right, by id.
extern NSString *g_active;              // The one on screen.

@interface EaselProject : NSObject
@property (nonatomic, copy) NSString *ident, *title, *branch, *when;
@property (nonatomic, copy) NSString *dir, *place;  // Its folder, and what it is listed under.
@property (nonatomic) BOOL pinned, news;            // `news` when it changed since it was on screen.
@property (nonatomic) NSInteger open;        // Comments nobody has dealt with.
@property (nonatomic, copy) NSString *cover; // When its cover was taken; empty when there is none.
@end

// A part of a project's canvas.
@interface EaselSection : NSObject
@property (nonatomic, copy) NSString *group, *title;
@property (nonatomic) NSInteger designs;
@end

extern NSArray<EaselProject *> *g_projects;
extern NSString *g_problem;         // Why they cannot be listed, or empty.
extern NSString *g_server_problem;  // Why the server did not start, or empty.
extern NSNotificationName const kProjectsChanged;
extern NSNotificationName const kTabsChanged;
extern NSNotificationName const kSectionsChanged;
extern NSNotificationName const kServerChanged;
extern NSNotificationName const kServerGone;
EaselProject *project_of(NSString *ident);
// The sections of a project that was on screen. A new array only when they changed.
NSArray<EaselSection *> *sections_of(NSString *ident);

// ---- parts.m: small views used in more than one place

// A one-line label that shows its full text on hover, but only while it is cut.
@interface EaselLabel : NSTextField
@end
EaselLabel *label(NSFont *font, NSColor *color);
// A symbol, a title and a line of text in the middle of an empty area, with a command to copy below.
NSView *message_view(NSString *symbol, NSString *title, NSString *text, NSString *command);
NSColor *fresh(void);   // What says that something changed. The page has the same.
NSColor *ground(void);  // The one background, in the window and on every page.

// A row of a list: a symbol, a title with perhaps a quiet line below it, and a count at the end.
@interface EaselCell : NSTableCellView
@property (nonatomic, readonly) EaselLabel *below;
@property (nonatomic, readonly) NSTextField *count;
- (instancetype)initHeading;
- (instancetype)initWithSymbol:(NSString *)symbol twoLines:(BOOL)two;  // The symbol is its identifier too.
- (void)show:(NSString *)title below:(NSString *)below count:(NSInteger)count means:(NSString *)means;
@property (nonatomic) BOOL news;  // A green dot.
@end

@interface EaselList : NSTableView
@property (nonatomic, copy) NSMenu * (^menuForRow)(NSInteger row);
@end
// What can be done with a project, wherever it is listed. nil when there is no such project.
NSMenu *project_menu(NSString *ident);
void point_at_rows(NSTableView *list);
NSScrollView *scroll_of(NSView *document);

// ---- search.m: finds a project, a section or a design by name

void search(NSWindow *over);

// ---- the window and what is in it

@interface EaselSidebar : NSViewController
@end

@interface EaselSections : NSViewController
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
- (void)zoomBy:(double)factor;  // 0 for full size.
- (void)showAll;
- (void)showChosen;
- (void)picturesOnly;           // The setting changed.
- (void)drawCovered:(BOOL)on;  // Whether the page goes on drawing behind other windows. It sleeps there otherwise.
@end

void go_to_section(NSString *title);  // On the canvas on screen.
// Opens the project if it is not, and goes to one of its designs, or else to a section.
void go_to(NSString *ident, NSString *design, NSString *section);
extern NSString *const kPicturesOnly;  // The setting that keeps every design a picture.
CGFloat side_widths(void);            // Of the sidebar and the section list, while they are open.
void point_at_controls(NSWindow *window);
NSString *js_string(NSString *s);

// A web view on one of the server's pages. It keeps trying until the page is there.
@interface EaselPage : NSObject
@property (nonatomic, readonly) WKWebView *view;
@property (nonatomic) NSWindow *hidden;  // Set for the page that draws pictures.
- (instancetype)initWithPath:(NSString *)path sleeps:(BOOL)sleeps;  // Whether it stops while it is out of sight.
- (void)load;
- (void)show:(NSString *)ident path:(NSString *)path;
- (void)cover:(NSEdgeInsets)by;  // Tells the page how much of it lies under something.
- (void)drop;
@end

double megabytes_of(WKWebView *view);

// Answers a page's `snaps` message: takes the pictures, writes them and tells the page.
void snaps(WKWebView *view, NSDictionary *message);
// The same for `cover`, a picture of a whole canvas, which the app draws itself.
void cover(WKWebView *view, NSDictionary *message);
