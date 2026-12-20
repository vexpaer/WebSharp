// Original vector landscapes. Reusable across the demo film and editable slides.
export function scene(index: number) {
  const [top, bottom, glow, back, mid, front, water] = [
    [
      "#204879",
      "#ffae77",
      "#fff2c8",
      "#a87a82",
      "#535477",
      "#192b4a",
      "#db957e",
    ],
    [
      "#aec4cf",
      "#fcf4dd",
      "#fffdfa",
      "#95acac",
      "#587c7e",
      "#123b46",
      "#6f9b9a",
    ],
    [
      "#152249",
      "#9e83be",
      "#faf3ff",
      "#71619c",
      "#40356d",
      "#171830",
      "#524988",
    ],
  ][index % 3];
  let seed = index + 77;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sunX = [1000, 470, 1190][index % 3],
    sunY = [360, 258, 244][index % 3];
  const ridge = (y: number, amp: number, base: number, fill: string) => {
    const points = Array.from({ length: 301 }, (_, i) => {
      const x = (i * 1600) / 300;
      const z =
        Math.sin(i * 0.031 + base) +
        0.38 * Math.sin(i * 0.082 + base) +
        0.14 * Math.sin(i * 0.21) +
        0.045 * Math.sin(i * 0.51) +
        random() * 0.05;
      return x.toFixed(1) + "," + (y - amp * z).toFixed(1);
    });
    return (
      '<polygon fill="' +
      fill +
      '" points="0,900 ' +
      points.join(" ") +
      ' 1600,900"/>'
    );
  };
  const ripples = Array.from({ length: 520 }, (_, i) => {
    const d = random(),
      x = i % 3 ? sunX + (random() - 0.5) * (90 + d * 270) : random() * 1600;
    return (
      '<path stroke="' +
      glow +
      '" stroke-width="' +
      (d * 3 + 1) +
      '" opacity="' +
      random() * (i % 3 ? 0.68 : 0.26) +
      '" d="M' +
      x +
      " " +
      (603 + d * 297) +
      "h" +
      (random() * 90 * d + 4) +
      '"/>'
    );
  }).join("");
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900"><defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="' +
    top +
    '"/><stop offset=".62" stop-color="' +
    bottom +
    '"/></linearGradient><linearGradient id="w" x2="0" y2="1"><stop stop-color="' +
    water +
    '"/><stop offset="1" stop-color="' +
    mid +
    '"/></linearGradient></defs><rect width="1600" height="900" fill="url(#s)"/><circle cx="' +
    sunX +
    '" cy="' +
    sunY +
    '" r="92" fill="' +
    glow +
    '"/>' +
    ridge(466, 64, 1 + index, back) +
    ridge(544, 72, 3 + index, mid) +
    '<rect y="600" width="1600" height="300" fill="url(#w)"/>' +
    ripples +
    '<path fill="' +
    front +
    '" d="M0 428L93 472 181 515 220 521 330 578 420 602 540 627 680 689 789 717 552 730 299 741 0 792Z M1600 483L1360 617 1206 643 1110 680 1600 706Z"/><path fill="' +
    front +
    '" d="M0 800Q310 786 469 900H0ZM1600 736Q1389 780 1136 900H1600Z"/></svg>';
  return "data:image/svg+xml;base64," + btoa(svg);
}
export async function raster(src: string, width = 1600, height = 900) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  c.getContext("2d")!.drawImage(img, 0, 0, width, height);
  return c.toDataURL("image/png");
}
