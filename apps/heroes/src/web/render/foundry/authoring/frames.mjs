const ink = "#111322";
const joint = "#25263a";
const recess = "#1a1b29";
const darkSteel = "#353447";

const palettes = [
  ["#43303b", "#732b3a", "#b94747", "#e67555", "#ffd39a", "#823e36", "#f7ab67"],
  ["#3c3132", "#665643", "#a07943", "#d0a45f", "#fff1bd", "#745542", "#e3ae63"],
  ["#322c4c", "#574a79", "#827bb1", "#bdb8db", "#f1f0ff", "#615a92", "#ceabff"],
  ["#173144", "#1a5268", "#257d8d", "#55b8b8", "#c5f8ee", "#346482", "#71eee7"],
  ["#263638", "#425345", "#6a784d", "#9aa568", "#f0db9a", "#685b41", "#cde299"],
  ["#273455", "#354780", "#4d6eb6", "#7d9de2", "#e1ecff", "#5666a4", "#9fdbff"],
  ["#433448", "#78523e", "#b17b42", "#dfa853", "#fff2a1", "#8d5d3b", "#ffd479"],
  ["#203534", "#39544a", "#55846d", "#87b78a", "#e1ffb1", "#487059", "#b7ff7c"],
  ["#27364a", "#4d637c", "#8298ae", "#b5d4db", "#e7ffff", "#5a7892", "#7de4ee"],
  ["#332449", "#59365e", "#8b508c", "#c280af", "#ffe4f2", "#76446c", "#fea9ed"],
  ["#412a33", "#774338", "#ab6c49", "#d79b5e", "#ffe7ab", "#8b563d", "#ffd283"],
  ["#302740", "#483c59", "#69567f", "#947db1", "#ece2f6", "#64547a", "#bea1ef"],
].map(([deep, shadow, main, light, shine, trim, glow]) => ({ deep, shadow, main, light, shine, trim, glow }));

const poses = [
  { width: 25, shoulder: 20, drop: 2, leg: 14, stance: -1, height: 0 },
  { width: 31, shoulder: 22, drop: 0, leg: 19, stance: 0, height: 2 },
  { width: 18, shoulder: 14, drop: 6, leg: 13, stance: 2, height: -1 },
  { width: 28, shoulder: 20, drop: 0, leg: 16, stance: -1, height: 1 },
  { width: 19, shoulder: 15, drop: 4, leg: 15, stance: -2, height: 0 },
  { width: 19, shoulder: 16, drop: 4, leg: 14, stance: -3, height: 2 },
  { width: 23, shoulder: 19, drop: 2, leg: 14, stance: -1, height: -1 },
  { width: 25, shoulder: 21, drop: 1, leg: 18, stance: 0, height: 1 },
  { width: 32, shoulder: 22, drop: 0, leg: 18, stance: -1, height: 1 },
  { width: 21, shoulder: 16, drop: 1, leg: 17, stance: 0, height: -1 },
  { width: 27, shoulder: 20, drop: 2, leg: 16, stance: 1, height: 2 },
  { width: 23, shoulder: 18, drop: 2, leg: 15, stance: -2, height: 0 },
];

function mirror(points, side) {
  return points.map(([x, y]) => [32 + side * x, y]);
}

function legs(p, paint, pose, index) {
  if (index === 9 || index === 11) {
    p.poly([[25, 39], [40, 39], [40, 46], [42, 52], [46, 58], [44, 60],
      [40, 59], [37, 61], [31, 59], [28, 62], [21, 60], [16, 61], [22, 52], [23, 45]], ink);
    p.poly([[26, 41], [39, 41], [39, 47], [41, 52], [44, 57], [41, 57],
      [37, 59], [31, 57], [28, 60], [22, 58], [18, 59], [24, 51], [24, 45]], paint.shadow);
    p.poly([[27, 41], [33, 42], [31, 47], [31, 53], [28, 59], [24, 57],
      [20, 58], [24, 50]], paint.main);
    p.line(26, 46, 24, 53, paint.light);
    p.line(24, 53, 21, 56, paint.trim);
    p.line(31, 47, 33, 55, paint.deep, 2);
    p.line(39, 49, 41, 55, paint.trim);
    p.line(31, 57, 35, 57, paint.trim);
    if (index === 11) {
      p.line(29, 47, 28, 51, paint.light);
      p.line(28, 54, 27, 56, paint.light);
      p.px(33, 54, paint.glow);
    }
    return;
  }
  for (const side of [-1, 1]) {
    const far = side === 1;
    const foot = pose.leg + (far ? -pose.stance : pose.stance);
    const floor = far ? 60 : 62;
    const knee = Math.floor(pose.leg * .74);
    const plate = far ? paint.shadow : paint.main;
    p.poly(mirror([[1, 41], [13, 41], [knee + 6, 48], [foot + 3, 55],
      [foot + 5, floor - 3], [foot + 4, floor], [foot - 7, floor],
      [foot - 8, floor - 2], [foot - 6, 52], [1, 48]], side), ink);
    p.poly(mirror([[3, 43], [12, 43], [knee + 3, 48], [foot + 1, 55],
      [foot + 3, floor - 3], [foot + 2, floor - 2], [foot - 6, floor - 2],
      [foot - 4, 53], [3, 47]], side), paint.deep);
    p.poly(mirror([[4, 44], [11, 44], [knee + 2, 48], [foot + 1, 52],
      [foot - 5, 53], [foot - 6, 49]], side), plate);
    p.poly(mirror([[foot - 4, 52], [foot + 1, 52], [foot + 3, floor - 4],
      [foot + 2, floor - 3], [foot - 6, floor - 3]], side), plate);
    p.line(32 + side * (foot - 5), floor - 4, 32 + side * (foot + 3), floor - 4, paint.light);
    p.line(32 + side * (foot - 2), 54, 32 + side * foot, 57, far ? paint.trim : paint.light);
    p.px(32 + side * (foot - 3), 54, paint.shine);
    if ([1, 3, 7, 8].includes(index)) {
      p.poly(mirror([[knee - 4, 46], [knee + 3, 47], [knee + 2, 51],
        [knee - 3, 52], [knee - 5, 49]], side), ink);
      p.poly(mirror([[knee - 3, 47], [knee + 2, 48], [knee + 1, 50],
        [knee - 3, 50]], side), plate);
      p.px(32 + side * (knee - 2), 48, paint.light);
    }
  }
}

function arms(p, paint, pose, index) {
  for (const side of [-1, 1]) {
    const far = side === 1;
    const shoulder = pose.shoulder + (far ? -2 : 1);
    const reach = [2, 5, 9].includes(index) && far ? 4 : 0;
    const forearm = shoulder - 2 + reach;
    const hand = forearm - (far ? 5 : 1);
    const top = 23 + pose.height + (far ? 2 : 0);
    const end = 46 + pose.drop + (far ? -3 : 1);
    const plate = far ? paint.shadow : paint.main;
    p.poly(mirror([[pose.width / 2 | 0, top], [shoulder - 4, top - 1], [shoulder + 3, top + 2],
      [shoulder + 5, top + 7], [forearm + 4, end - 7], [hand + 4, end - 4], [hand + 4, end],
      [hand, end + 2], [hand - 5, end], [hand - 5, end - 6], [shoulder - 5, top + 13],
      [pose.width / 2 - 2 | 0, top + 10]], side), ink);
    p.poly(mirror([[shoulder - 5, top + 2], [shoulder + 2, top + 3], [shoulder + 3, top + 8],
      [forearm + 2, end - 7], [hand + 2, end - 5], [hand + 3, end - 1], [hand - 3, end],
      [hand - 4, end - 5], [shoulder - 6, top + 13]], side), paint.deep);
    p.poly(mirror([[shoulder - 1, top + 11], [forearm + 2, end - 9],
      [hand + 2, end - 5], [hand - 3, end - 4], [shoulder - 5, top + 14]], side), plate);
    p.line(32 + side * (forearm - 1), end - 8, 32 + side * (hand + 2), end - 6, paint.light);
    p.line(32 + side * (hand - 3), end - 3, 32 + side * (hand + 2), end - 4, paint.trim);
    p.px(32 + side * (hand - 1), end - 2, paint.light);

    if ([2, 4, 9].includes(index)) {
      p.poly(mirror([[shoulder - 5, top + 2], [shoulder, top + 2], [shoulder + 2, top + 4],
        [shoulder + 2, top + 8], [shoulder - 3, top + 9], [shoulder - 7, top + 8]], side), plate);
      p.line(32 + side * (shoulder - 4), top + 3, 32 + side * shoulder, top + 3, paint.light);
      p.line(32 + side * (shoulder - 3), top + 8, 32 + side * (shoulder + 1), top + 7, paint.trim);
      continue;
    }
    const square = [1, 7, 8].includes(index);
    const trimEnd = square ? top + 9 : top + 7;
    p.poly(mirror([[shoulder - 9, top + 2], [shoulder - 6, top], [shoulder, top],
      [shoulder + 3, top + 3], [shoulder + (square ? 3 : 2), trimEnd],
      [shoulder - 4, trimEnd + 2], [shoulder - 8, trimEnd]], side), plate);
    p.line(32 + side * (shoulder - 6), top + 1, 32 + side * shoulder, top + 1, paint.light);
    p.line(32 + side * shoulder, top + 2, 32 + side * (shoulder + 2), top + 4, paint.light);
    p.line(32 + side * (shoulder - 6), trimEnd + 1, 32 + side * (shoulder + 2), trimEnd, paint.trim);
    p.px(32 + side * (shoulder - 3), top + 2, paint.shine);
  }
}

function torso(p, paint, pose, index) {
  const edge = Math.floor(pose.width / 2);
  const sash = [4, 6, 9, 10, 11].includes(index);
  const lower = index === 9 ? 45 : 44;
  p.poly([[25, 21], [38, 21], [42, 24], [32 + edge, 26], [31 + edge, 34],
    [40, 40], [43, lower], [39, lower + 4], [32, lower + 1], [23, lower + 4],
    [20, lower], [24, 39], [33 - edge, 34], [32 - edge, 27], [24, 23]], ink);
  p.poly([[26, 23], [37, 23], [41, 26], [31 + edge, 28], [30 + edge, 33],
    [39, 39], [41, lower], [38, lower + 2], [32, lower], [24, lower + 2],
    [22, lower], [25, 39], [34 - edge, 33], [34 - edge, 28]], paint.shadow);
  p.poly([[26, 24], [34, 24], [36, 27], [34, 33], [31, 37],
    [26, 38], [34 - edge, 32], [34 - edge, 29]], paint.main);
  p.line(33 - edge, 28, 26, 25, paint.light);
  p.line(25, 27, 30, 26, paint.light);
  p.line(32, 29, 34, 27, paint.trim);
  p.poly([[36, 27], [39, 27], [30 + edge, 28], [29 + edge, 32],
    [39, 36], [34, 35]], paint.deep);
  p.line(36, 26, 29 + edge, 28, paint.trim);
  p.line(35, 29, 33, 35, paint.main);
  p.rect(25, 39, 14, 3, ink);
  p.rect(26, 39, 12, 1, paint.trim);
  p.rect(30, 39, 4, 3, paint.light);
  p.px(31, 40, paint.shadow);
  p.px(32, 39, paint.shine);
  p.line(24, lower - 1, 23, lower + 1, paint.light);
  p.line(27, lower, 26, lower + 1, paint.trim);
  p.line(36, lower - 1, 38, lower + 1, paint.trim);
  if (sash) {
    p.poly([[24, 24], [27, 24], [39, 37], [38, 40], [35, 37], [24, 28]], paint.deep);
    p.line(25, 25, 38, 38, paint.main, 2);
    p.line(25, 25, 33, 33, paint.light);
    p.px(26, 26, paint.shine);
    p.poly([[31, 42], [36, 42], [38, 49], [33, 52], [30, 48]], ink);
    p.poly([[32, 43], [35, 43], [36, 49], [33, 50], [32, 48]], paint.main);
    p.line(34, 43, 35, 48, paint.trim);
    return;
  }
  p.poly([[28, 28], [31, 26], [34, 28], [34, 32], [31, 35], [28, 32]], ink);
  p.poly([[29, 29], [31, 28], [33, 29], [33, 31], [31, 33], [29, 31]], paint.light);
  p.px(30, 29, paint.shine);
  p.px(32, 31, paint.trim);
}

function hood(p, paint, index) {
  const angular = index === 9;
  p.poly([[21, 22], [21, 17], [23, 12], [27, 9], [32, angular ? 7 : 9],
    [39, 10], [43, 16], [44, 21], [46, 26], [39, 29], [33, 25], [28, 28], [19, 26]], ink);
  p.poly([[22, 23], [23, 16], [26, 12], [32, angular ? 9 : 11], [38, 12], [41, 16],
    [42, 23], [44, 25], [39, 27], [33, 24], [28, 26], [21, 25]], paint.shadow);
  p.poly([[22, 24], [24, 16], [28, 12], [32, angular ? 9 : 11], [36, 12],
    [31, 14], [27, 18], [26, 23], [24, 25]], paint.main);
  p.line(25, 15, 29, 12, paint.light);
  p.line(38, 13, 41, 17, paint.deep);
  p.poly([[26, 19], [29, 16], [35, 16], [39, 18], [39, 22], [35, 25], [29, 23]], recess);
  if (angular) {
    p.rect(28, 19, 3, 1, paint.glow);
    p.rect(35, 19, 3, 1, paint.glow);
    p.px(31, 22, paint.shadow);
  } else {
    p.poly([[27, 19], [30, 18], [36, 18], [38, 19], [36, 21], [29, 21]], "#b68c75");
    p.rect(28, 19, 2, 1, "#f2c99e");
    p.rect(31, 19, 1, 1, ink);
    p.rect(35, 19, 1, 1, ink);
    p.line(28, 23, 27, 25, paint.light);
  }
  p.line(30, 25, 34, 25, paint.trim);
  p.px(26, 15, paint.shine);
}

function visorHelm(p, paint, index) {
  const wide = [1, 3, 7, 8].includes(index);
  const side = wide ? 11 : 9;
  const left = 32 - side;
  const right = 32 + side;
  const rounded = index === 3;
  const high = [2, 5, 11].includes(index);
  const top = high ? 8 : 10;
  if (index === 7) {
    p.poly([[21, 23], [21, 13], [24, 10], [39, 10], [43, 13], [43, 22], [40, 25], [25, 25]], ink);
    p.poly([[22, 22], [22, 14], [25, 11], [39, 11], [42, 14], [42, 22], [39, 24], [25, 24]], paint.shadow);
    p.rect(25, 12, 14, 2, paint.light);
    p.rect(23, 15, 2, 6, paint.main);
    p.rect(24, 15, 16, 8, ink);
    p.rect(25, 16, 14, 6, "#15363b");
    p.rect(27, 17, 10, 1, paint.shadow);
    p.rect(28, 18, 2, 2, paint.glow);
    p.rect(34, 18, 2, 2, paint.glow);
    p.rect(31, 21, 2, 1, paint.light);
    p.px(24, 13, paint.shine);
    return;
  }
  p.poly([[left, 22], [left, 15], [25, top + 1], [29, top], [38, top],
    [right - 1, 12], [right + 1, 17], [right + 1, 22],
    [38, 26], [27, 26], [left + 1, 24]], ink);
  p.poly([[left + 2, 22], [left + 2, 15], [27, top + 1], [37, top + 1],
    [right - 2, 13], [right, 17], [right, 21], [38, 24], [27, 24]], paint.shadow);
  p.poly([[left + 2, 19], [left + 3, 15], [27, top + 2], [36, top + 2],
    [37, 15], [31, 17], [27, 21], [left + 3, 22]], paint.main);
  p.line(left + 3, 16, 26, top + 3, paint.light);
  p.line(26, top + 3, 33, top + 3, paint.light);
  p.px(26, top + 3, paint.shine);
  p.line(right - 4, 13, right - 1, 15, paint.trim);

  if (rounded) {
    p.poly([[24, 16], [27, 14], [37, 14], [40, 16], [40, 21], [37, 23], [27, 23], [24, 21]], ink);
    p.poly([[25, 16], [28, 15], [37, 15], [39, 17], [39, 21], [36, 22], [28, 22], [25, 20]], "#193e55");
    p.line(27, 16, 35, 16, paint.light);
    p.line(26, 17, 26, 19, paint.glow);
    p.rect(36, 20, 2, 1, "#4e95a5");
    p.px(29, 16, paint.shine);
  } else if (index === 10) {
    p.poly([[25, 16], [38, 15], [39, 19], [37, 23], [33, 25], [27, 22]], "#9a644b");
    p.poly([[26, 17], [32, 16], [37, 16], [36, 20], [31, 23], [27, 20]], "#cea77a");
    p.rect(26, 17, 11, 1, ink);
    p.px(28, 18, ink);
    p.px(35, 18, ink);
    p.rect(30, 20, 5, 1, joint);
    p.rect(31, 22, 4, 2, paint.deep);
    p.rect(23, 15, 18, 2, paint.trim);
    p.line(23, 15, 34, 15, paint.light);
  } else if (index === 6) {
    p.poly([[24, 16], [39, 16], [38, 21], [35, 23], [27, 22], [23, 19]], recess);
    p.line(26, 18, 32, 18, "#c08b68");
    p.rect(28, 18, 2, 1, "#f8c298");
    p.rect(34, 18, 2, 1, paint.glow);
    p.poly([[23, 20], [28, 21], [35, 21], [39, 19], [38, 23],
      [35, 24], [28, 24], [24, 23]], paint.trim);
    p.line(26, 22, 33, 23, paint.light);
  } else {
    const tilt = index === 2 || index === 5 || index === 11;
    const visor = tilt
      ? [[24, 16], [30, 17], [36, 17], [41, 15], [39, 21], [34, 22], [29, 22], [25, 20]]
      : [[23, 16], [27, 16], [31, 17], [37, 16], [41, 16], [40, 21], [34, 22], [28, 22], [24, 21]];
    p.poly(visor, recess);
    p.line(25, 18, 29, 19, paint.glow);
    p.line(35, 19, 39, 18, paint.glow);
    p.px(28, 18, paint.shine);
    p.px(37, 18, paint.shine);
    if (index === 0 || index === 1 || index === 8) {
      p.poly([[30, 15], [33, 15], [34, 18], [33, 23], [31, 23], [30, 20]], paint.main);
      p.line(31, 15, 31, 21, paint.light);
    }
  }
  p.line(26, 24, 37, 24, paint.trim);
  p.px(left + 2, 21, paint.light);
}

function signatures(p, paint, index) {
  switch (index) {
    case 0:
      p.line(15, 30, 20, 29, paint.shine);
      p.line(13, 35, 15, 33, paint.light);
      break;
    case 1:
      p.rect(11, 28, 7, 5, paint.trim);
      p.rect(12, 29, 5, 2, paint.main);
      p.px(12, 29, paint.shine);
      p.rect(47, 31, 5, 3, paint.deep);
      p.px(48, 31, paint.light);
      p.px(50, 31, paint.light);
      break;
    case 2:
      p.poly([[24, 34], [30, 38], [28, 47], [23, 51], [21, 46]], ink);
      p.poly([[25, 36], [28, 39], [26, 47], [23, 48], [23, 43]], paint.light);
      p.line(24, 46, 26, 41, paint.shine);
      break;
    case 3:
      p.line(20, 29, 23, 36, darkSteel, 3);
      p.line(20, 29, 23, 36, paint.light);
      p.line(44, 29, 41, 36, darkSteel, 3);
      p.line(44, 29, 41, 36, paint.light);
      p.px(20, 29, paint.glow);
      p.px(44, 29, paint.glow);
      break;
    case 4:
      p.poly([[22, 33], [26, 33], [28, 36], [27, 40], [21, 40], [20, 36]], ink);
      p.rect(22, 35, 4, 3, paint.trim);
      p.line(22, 35, 25, 35, paint.light);
      break;
    case 5:
      p.line(27, 32, 36, 31, paint.shine);
      p.line(23, 34, 28, 33, paint.glow);
      p.line(41, 39, 44, 38, paint.glow);
      p.line(26, 11, 34, 10, paint.shine);
      break;
    case 6:
      p.line(25, 22, 32, 22, paint.shine);
      p.px(35, 21, paint.shine);
      p.line(24, 45, 28, 42, paint.light);
      break;
    case 7:
      p.rect(26, 30, 12, 6, ink);
      p.rect(27, 31, 10, 4, paint.deep);
      p.rect(28, 32, 2, 2, paint.trim);
      p.rect(31, 32, 2, 2, paint.light);
      p.rect(34, 32, 2, 2, paint.glow);
      p.line(14, 39, 17, 38, paint.glow);
      break;
    case 8:
      p.line(16, 25, 13, 29, paint.shine, 2);
      p.line(46, 27, 51, 30, paint.shine);
      p.line(22, 35, 27, 37, paint.light);
      p.line(39, 37, 42, 35, paint.light);
      break;
    case 9:
      p.poly([[24, 41], [26, 44], [27, 50], [25, 55], [21, 56], [20, 54], [21, 46]], ink);
      p.poly([[24, 44], [25, 48], [24, 54], [21, 54], [22, 49]], paint.main);
      p.line(22, 53, 24, 48, paint.light);
      p.px(25, 47, paint.glow);
      p.px(33, 45, paint.glow);
      break;
    case 10:
      p.line(23, 37, 35, 26, paint.light, 2);
      p.rect(24, 34, 3, 3, paint.trim);
      p.px(24, 34, paint.shine);
      p.line(38, 42, 40, 45, paint.light);
      p.poly([[41, 36], [46, 33], [50, 37], [48, 42], [43, 43], [40, 40]], ink);
      p.poly([[42, 37], [46, 35], [48, 37], [47, 41], [44, 41]], paint.main);
      p.px(45, 37, paint.shine);
      break;
    case 11:
      p.line(26, 35, 30, 39, paint.trim, 2);
      p.line(38, 36, 34, 39, paint.light);
      p.px(32, 37, paint.shine);
      p.line(40, 45, 41, 49, paint.light);
      break;
  }
}

export function drawFrame(p, index) {
  const paint = palettes[index];
  const pose = poses[index];
  legs(p, paint, pose, index);
  arms(p, paint, pose, index);
  torso(p, paint, pose, index);
  p.rect(27, 20, 11, 5, ink);
  p.rect(28, 22, 9, 2, joint);
  if (index === 4 || index === 9) hood(p, paint, index);
  else visorHelm(p, paint, index);
  signatures(p, paint, index);
}
