// The canvas: what is on it, the pictures and words it is made of, and the view that draws them.
// Everything is drawn by the graphics chip from a thread of its own, so nothing the rest of the app does can hold it up.
#pragma once
#import "easel.h"
#import <Metal/Metal.h>
#import <os/lock.h>
#import <simd/simd.h>

// What one shape is: a piece of a picture, a word, a line around a box, a filled box, or a straight line with round ends.
enum { kPicture, kWord, kRing, kFill, kLine };
// `form` is the kind, a radius or width, a line's width or a fade, and the least radius.
typedef struct { simd_float4 place, spot, color, form; } Shape;
typedef struct { double x, y, zoom; } Camera;  // From points of the canvas to points of the view.

id<MTLDevice> chip(void);
id<MTLCommandQueue> chip_queue(void);

// ---- sheets.m: pictures on the graphics chip

enum { kLevels = 5 };  // An eighth, a quarter, a half, the design's own size, and twice that.

@interface EaselSheet : NSObject {
  @public
    id<MTLTexture> texture;
    size_t bytes;
    int level;
    uint64_t usedAt;      // The frame it was last drawn in.
    uint32_t first, count;  // Its shapes in the frame that is being made.
}
@end

typedef struct { EaselSheet *sheet; float u0, v0, u1, v1, ratio; double version; } Piece;

// All sizes of one design's picture that are there, and which versions are on their way.
@interface EaselPicture : NSObject {
  @public
    Piece pieces[kLevels];
    double asked[kLevels];
}
@end

typedef struct { EaselPicture *picture; NSString *name; double version, far; int level; } Wanted;

@interface EaselPictures : NSObject
@property (nonatomic, copy) NSString *project;
- (instancetype)initWithFolder:(NSString *)folder changed:(dispatch_block_t)changed;
- (EaselPicture *)named:(NSString *)name;
// Loads the smallest size of these, all of it in the background.
- (void)loadSmall:(NSArray<NSString *> *)names versions:(const double *)versions;
// Loads sharper ones, nearest first, a few at a time. `now` waits until all are there, for a picture that is taken once.
- (void)load:(Wanted *)wanted count:(size_t)n moving:(bool)moving now:(bool)now;
// Lets go of sharp ones that were not drawn in this frame, longest ago first, until only this many bytes of them are left.
- (void)trim:(size_t)keep frame:(uint64_t)frame;
- (NSArray<EaselSheet *> *)sheets;
- (void)waitForSmall;
@end
extern os_unfair_lock g_pictures;  // Held while pieces are read or changed.
int level_for(double needed);      // The size that is sharp when this many pixels cover one of the design's.

// ---- words.m: text on the graphics chip

typedef struct { float u0, v0, u1, v1, width, height; } Word;

@interface EaselWords : NSObject
@property (nonatomic, readonly) id<MTLTexture> texture;
@property (nonatomic, readonly) bool isWaiting;  // Some words had no time in this frame.
- (void)startFrame:(bool)all;
// False while it has to wait. `size` and what comes back are pixels.
- (bool)word:(NSString *)text size:(double)size scale:(double)scale weight:(int)weight into:(Word *)word drawn:(double *)drawn;
@end

// ---- scene.m: what is on the canvas

@interface EaselDesign : NSObject {
  @public
    CGRect rect;
    double unit, version;
    bool sharp, made;
    int mark;  // Where its comments are: waiting, working, answered, not sent, or -1 for none that is open.
    bool news;  // It changed since the person looked.
    NSString *name, *label, *note, *problem;
    EaselPicture *picture;
}
@end

@interface EaselScene : NSObject {
  @public
    NSArray<EaselDesign *> *designs;
    CGRect bounds;
    NSString *focused;
    bool labels;
}
- (instancetype)initWith:(NSDictionary *)told pictures:(EaselPictures *)pictures;
- (EaselDesign *)designNamed:(NSString *)name;
- (EaselDesign *)designAt:(CGPoint)point camera:(Camera)camera;  // In the view, its name included.
- (CGRect)boxOf:(NSString *)title;  // Null when there is no such section.
@end

typedef struct { CGSize size; double scale; bool moving, still, now; uint64_t frame; } Look;

// Turns a scene into shapes, for one frame.
@interface EaselDrawing : NSObject
- (instancetype)initWithPictures:(EaselPictures *)pictures;
@property (nonatomic) MTLClearColor ground;
// Whether something has to wait for the next frame.
- (bool)draw:(EaselScene *)scene camera:(Camera)camera look:(Look)look into:(id<MTLTexture>)texture with:(id<MTLCommandBuffer>)commands;
@end

// ---- surface.m: the view

// The movement as it was on screen, then where time may have gone: between two asks for a picture, in making one, and on the chip. All in ms.
typedef struct { double fps, worst; int late, frames; double asked, made, chip; } Smoothness;

@protocol EaselSurfaceOwner
- (void)moved;                                     // The person moves it right now.
- (void)leaves;                                    // The canvas begins to move, and the page with it.
- (void)rested:(Camera)camera;                     // The canvas stopped here.
- (void)picked:(NSString *)name;                   // A design was clicked, or nil: the canvas beside them.
- (void)measured:(Smoothness)how;                  // How the last movement was, as it really was on screen.
@end

@interface EaselSurface : NSView
@property (nonatomic, weak) id<EaselSurfaceOwner> owner;
@property (nonatomic) CALayer *glass;              // Moves with the canvas until the page has caught up.
@property (nonatomic) bool slides;                 // The page has something that belongs to a place on the canvas.
@property (nonatomic, readonly) Camera camera;
@property (nonatomic) NSEdgeInsets covered;        // What lies over it: the sidebar and the toolbar.
@property (nonatomic, readonly) EaselScene *scene;
- (void)show:(EaselScene *)scene pictures:(EaselPictures *)pictures remembering:(NSString *)ident;
- (void)choose:(NSString *)name;                   // Draws the ring around this design, or none.
- (void)goTo:(CGRect)rect;                         // Glides there.
- (void)zoomBy:(double)factor;
- (void)pageTurnsTo:(Camera)camera;                // The same, while the page is being put on screen: the slide goes with it.
- (void)pageIsAt:(Camera)camera;                   // The page over it is drawn for this camera now.
- (bool)pageIsThere;                               // Whether the page is drawn for where the canvas is now.
- (void)sayWhere;                                  // Says once more where it rests, to a page that is new.
- (void)wake;                                      // Something looks different.
@end

// A picture of a scene, for the home page. The caller releases it.
CGImageRef copy_scene_image(EaselScene *scene, EaselPictures *pictures, Camera camera, CGSize size, double scale, NSColor *ground);
