/** What one shape is: a piece of a picture, a word, a line around a box, a filled box, or a straight line with round ends. */
export const KIND = { picture: 0, text: 1, ring: 2, fill: 3, line: 4 } as const;
export type Color = readonly [number, number, number, number];

/** Numbers for each shape: its place, its place on the sheet, its colour, and its kind with two sizes. */
const FLOATS = 16;
const PARTS = 4;

const VERTEX = `#version 300 es
layout(location=0) in vec4 place; layout(location=1) in vec4 sheetPlace; layout(location=2) in vec4 color; layout(location=3) in vec4 form;
uniform vec3 camera; uniform vec2 size; uniform float still; uniform vec2 shift;
out vec2 at; out vec2 spot; flat out vec2 reach; flat out vec4 tint; flat out vec3 shape;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 point;
  tint = color; shape = form.xyz; spot = vec2(0);
  if (form.x == 4.) {
    vec2 a = place.xy * camera.z + camera.xy, b = place.zw * camera.z + camera.xy;
    float far = max(length(b - a), .001);
    vec2 along = (b - a) / far;
    reach = vec2(far / 2., 0);
    at = (corner * 2. - 1.) * (reach + form.y / 2. + 1.);
    point = (a + b) / 2. + along * at.x + vec2(-along.y, along.x) * at.y;
  } else {
    // Words and what is behind them are given in pixels of the screen, everything else in those of the canvas.
    bool fixedSize = form.x == 1. || form.x == 3.;
    vec2 from = fixedSize ? place.xy + shift : place.xy * camera.z + camera.xy, extent = fixedSize ? place.zw : place.zw * camera.z;
    // On whole pixels a picture is as sharp as it was taken. Not while it moves: each would jump on its own.
    if (still == 1.) from = floor(from + .5);
    if (!fixedSize) shape.y *= camera.z;
    float pad = form.x == 2. ? form.z + 1. : 0.;
    if (form.x == 2.) shape.y = max(shape.y, form.w);
    reach = extent / 2.;
    at = (corner * 2. - 1.) * (reach + pad);
    point = from + reach + at;
    spot = mix(sheetPlace.xy, sheetPlace.zw, corner);
  }
  gl_Position = vec4(point / size * vec2(2, -2) + vec2(-1, 1), 0, 1);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 at; in vec2 spot; flat in vec2 reach; flat in vec4 tint; flat in vec3 shape;
uniform sampler2D sheet;
out vec4 color;
float box(float radius) {
  float r = min(radius, min(reach.x, reach.y));
  vec2 q = abs(at) - reach + r;
  return min(max(q.x, q.y), 0.) + length(max(q, 0.)) - r;
}
void main() {
  if (shape.x == 0.) color = vec4(texture(sheet, spot).rgb, 1) * clamp(.5 - box(shape.y), 0., 1.);
  else if (shape.x == 1.) color = tint * texture(sheet, spot).r * (shape.z > 0. ? clamp((reach.x - at.x) / shape.z, 0., 1.) : 1.);
  else if (shape.x == 2.) color = tint * clamp(.5 + shape.z / 2. - abs(box(shape.y) - shape.z / 2.), 0., 1.);
  else if (shape.x == 3.) color = tint * clamp(.5 - box(shape.y), 0., 1.);
  else color = tint * clamp(.5 + shape.y / 2. - length(vec2(max(abs(at.x) - reach.x, 0.), at.y)), 0., 1.);
}`;

/** A list of shapes that keeps its memory from one frame to the next. */
export class Shapes {
  data = new Float32Array(FLOATS * 64);
  count = 0;

  add(kind: number, x: number, y: number, width: number, height: number, first: number, second: number, color: Color = NONE, u0 = 0, v0 = 0, u1 = 0, v1 = 0, third = 0) {
    if ((this.count + 1) * FLOATS > this.data.length) {
      const bigger = new Float32Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    const { data } = this;
    let at = this.count++ * FLOATS;
    data[at++] = x; data[at++] = y; data[at++] = width; data[at++] = height;
    data[at++] = u0; data[at++] = v0; data[at++] = u1; data[at++] = v1;
    data[at++] = color[0]; data[at++] = color[1]; data[at++] = color[2]; data[at++] = color[3];
    data[at++] = kind; data[at++] = first; data[at++] = second; data[at] = third;
  }
}
const NONE: Color = [0, 0, 0, 0];

export type Batch = { shapes: Shapes; sheet: WebGLTexture | null };

/** Lists of shapes that lie on the graphics chip, ready to be drawn as often as one likes. */
export class Drawing {
  readonly buffer: WebGLBuffer;
  parts: { from: number; count: number; sheet: WebGLTexture | null }[] = [];
  constructor(buffer: WebGLBuffer) { this.buffer = buffer; }
}

/** Draws lists of shapes. */
export class Gpu {
  readonly gl: WebGL2RenderingContext;
  readonly mostSide: number;
  readonly #canvas: HTMLCanvasElement;
  #uniforms!: { camera: WebGLUniformLocation | null; size: WebGLUniformLocation | null; still: WebGLUniformLocation | null; shift: WebGLUniformLocation | null };
  #all = new Float32Array(0);

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false });
    if (!gl) throw new Error("This web view cannot draw");
    this.gl = gl;
    this.#canvas = canvas;
    this.mostSide = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.setUp();
  }

  /** Also after the graphics chip was taken away and given back. */
  setUp() {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type);
      if (!shader) return;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader) ?? "The shader is wrong");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    this.#uniforms = { camera: gl.getUniformLocation(program, "camera"), size: gl.getUniformLocation(program, "size"), still: gl.getUniformLocation(program, "still"), shift: gl.getUniformLocation(program, "shift") };
    for (let part = 0; part < PARTS; part++) {
      gl.enableVertexAttribArray(part);
      gl.vertexAttribDivisor(part, 1);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  /** A sheet with these pixels, four bytes each. `isShrunk` when it will be seen much smaller than it is. */
  makeSheet(pixels: Uint8Array, width: number, height: number, isShrunk: boolean): WebGLTexture {
    const { gl } = this;
    const sheet = this.#texture(isShrunk ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (isShrunk) {
      // Further down neighbours on the sheet would run into each other.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 3);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    return sheet;
  }

  /** An empty sheet with one byte for each pixel, for words. */
  makeTextSheet(side: number): WebGLTexture {
    const { gl } = this;
    const sheet = this.#texture(gl.LINEAR);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, side, side);
    return sheet;
  }

  writeText(sheet: WebGLTexture, pixels: Uint8Array, x: number, y: number, width: number, height: number) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, sheet);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, gl.RED, gl.UNSIGNED_BYTE, pixels);
  }

  #texture(small: number): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, small);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  makeDrawing = () => new Drawing(this.gl.createBuffer());

  /** Puts these shapes on the graphics chip, in the place of what the drawing held. */
  fill(drawing: Drawing, batches: Batch[]) {
    const { gl } = this;
    const total = batches.reduce((sum, { shapes }) => sum + shapes.count, 0) * FLOATS;
    if (this.#all.length < total) this.#all = new Float32Array(total * 1.5);
    drawing.parts = [];
    let from = 0;
    for (const { shapes, sheet } of batches) {
      if (shapes.count > 0) this.#all.set(shapes.data.subarray(0, shapes.count * FLOATS), from * FLOATS);
      drawing.parts.push({ from, count: shapes.count, sheet });
      from += shapes.count;
    }
    if (total === 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, drawing.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.#all, gl.DYNAMIC_DRAW, 0, total);
  }

  /** Starts a new picture. The camera is in pixels of the screen, not of the page. `shift` is how far it moved since shapes with a fixed place on the screen were put there. */
  begin(camera: { x: number; y: number; zoom: number }, shift: { x: number; y: number }, size: { width: number; height: number }, ground: Color, isStill: boolean) {
    const { gl } = this;
    if (this.#canvas.width !== size.width || this.#canvas.height !== size.height) {
      this.#canvas.width = size.width;
      this.#canvas.height = size.height;
    }
    gl.viewport(0, 0, size.width, size.height);
    gl.clearColor(...(ground as [number, number, number, number]));
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform3f(this.#uniforms.camera, camera.x, camera.y, camera.zoom);
    gl.uniform2f(this.#uniforms.shift, shift.x, shift.y);
    gl.uniform2f(this.#uniforms.size, size.width, size.height);
    gl.uniform1f(this.#uniforms.still, isStill ? 1 : 0);
  }

  /** Draws some of a drawing's lists over what is there. One list with one sheet is one call, however long it is. */
  paint({ buffer, parts }: Drawing, first: number, end: number) {
    const { gl } = this;
    let isBound = false;
    for (const { from, count, sheet } of parts.slice(first, end)) {
      if (count === 0) continue;
      if (!isBound) gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      isBound = true;
      for (let part = 0; part < PARTS; part++) gl.vertexAttribPointer(part, 4, gl.FLOAT, false, FLOATS * 4, (from * FLOATS + part * 4) * 4);
      gl.bindTexture(gl.TEXTURE_2D, sheet);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }
  }
}

/** A colour as CSS writes it, multiplied with its own opacity as the graphics chip wants it. */
export function readColor(css: string): Color {
  const context = new OffscreenCanvas(1, 1).getContext("2d");
  if (!context) throw new Error("This web view cannot draw");
  context.fillStyle = css;
  context.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(0, 0, 1, 1).data;
  const share = alpha / 255;
  return [(red / 255) * share, (green / 255) * share, (blue / 255) * share, share];
}
