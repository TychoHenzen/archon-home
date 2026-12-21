// Frames for the render tests: a stand-in for a picture that carries the PNG
// start and end markers the render gate checks, and the broken frames a full
// disk leaves.
const START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const END = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

// A frame whose picture data is `text`, so two frames differ when their text does.
export const pngFrame = (text) => Buffer.concat([Buffer.from(START), Buffer.from(text), Buffer.from(END)]);

// A frame that starts like a picture and was cut off before its end.
export const cutShortFrame = (text = "picture") => pngFrame(text).subarray(0, 20);

// JavaScript source that defines pngFrame for a stand-in capture tool.
export const PNG_FRAME_SOURCE = `const pngFrame = (text) => Buffer.concat([
  Buffer.from(${JSON.stringify(START)}),
  Buffer.from(text),
  Buffer.from(${JSON.stringify(END)}),
]);
`;
