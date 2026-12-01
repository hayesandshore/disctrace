// Small vector and rotation helpers for the angle maths. Vectors are [x, y, z].
// A rotation is a unit quaternion [w, x, y, z] that takes sensor axes to ground
// axes: rotate(q, v) is the vector v, given in sensor axes, seen from the ground.
// No browser features: runs in Node for the tests.

export const G = 9.80665;                 // one g, in m/s²
export const RAD = Math.PI / 180;         // degrees to radians

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a) => {
  const n = norm(a);
  return n ? scale(a, 1 / n) : [0, 0, 0];
};
export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** Two rotations in a row: first b, then a. */
export function multiply(a, b) {
  const [aw, ax, ay, az] = a;
  const [bw, bx, by, bz] = b;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

export const inverse = (q) => [q[0], -q[1], -q[2], -q[3]];

export function normalise(q) {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** The vector v turned by the rotation q. */
export function rotate(q, v) {
  const [w, x, y, z] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ];
}

/** The rotation for a turn given as axis times angle (radians). */
export function fromTurn(turn) {
  const angle = norm(turn);
  if (angle < 1e-9) return normalise([1, turn[0] / 2, turn[1] / 2, turn[2] / 2]);
  const s = Math.sin(angle / 2) / angle;
  return [Math.cos(angle / 2), turn[0] * s, turn[1] * s, turn[2] * s];
}

/** A rotation as axis times angle (radians), the short way round. */
export function toTurn(q) {
  let [w, x, y, z] = q;
  if (w < 0) [w, x, y, z] = [-w, -x, -y, -z];
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) return [2 * x, 2 * y, 2 * z];
  const angle = 2 * Math.atan2(s, w);
  return [(x * angle) / s, (y * angle) / s, (z * angle) / s];
}

/** The shortest rotation that takes the unit vector u onto the unit vector v. */
export function between(u, v) {
  const d = dot(u, v);
  if (d < -0.999999) {
    // Opposite: half a turn about anything square to u.
    const axis = unit(Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]));
    return [0, axis[0], axis[1], axis[2]];
  }
  const c = cross(u, v);
  return normalise([1 + d, c[0], c[1], c[2]]);
}

/** Part of the way from rotation a to rotation b: s is 0 at a and 1 at b. */
export function blend(a, b, s) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let to = b;
  if (d < 0) {
    to = [-b[0], -b[1], -b[2], -b[3]];
    d = -d;
  }
  if (d > 0.9995) return normalise(a.map((value, i) => value + (to[i] - value) * s));
  const angle = Math.acos(d);
  const fromPart = Math.sin((1 - s) * angle) / Math.sin(angle);
  const toPart = Math.sin(s * angle) / Math.sin(angle);
  return a.map((value, i) => value * fromPart + to[i] * toPart);
}
