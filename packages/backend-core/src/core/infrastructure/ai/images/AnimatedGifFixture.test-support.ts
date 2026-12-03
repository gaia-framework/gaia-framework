import sharp from 'sharp';

export function animatedGifFixture(delays: [number, number]): Promise<Buffer> {
  const width = 8;
  const height = 8;
  const red = Buffer.alloc(width * height * 3);
  const blue = Buffer.alloc(width * height * 3);

  for (let index = 0; index < red.length; index += 3) {
    red[index] = 255;
    blue[index + 2] = 255;
  }

  return sharp(Buffer.concat([red, blue]), {
    raw: { width, height: height * 2, channels: 3, pageHeight: height },
  }).gif({ loop: 0, delay: delays }).toBuffer();
}
