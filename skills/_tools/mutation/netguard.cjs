/** Jest setup file for the copy: only this machine can be reached (the in-memory MongoDB lives there). */
const net = require("node:net");

const LOCAL = /^(localhost|::1|::|0\.0\.0\.0|127\.[\d.]+|::ffff:127\.[\d.]+)$/i;

if (!net.Socket.prototype.__mutationGuard) {
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.__mutationGuard = true;
  net.Socket.prototype.connect = function guarded(...args) {
    // net.connect() passes its normalised [options, callback] array as the only argument
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof first === "object" ? (first.path ? null : first.host) : typeof first === "number" ? args[1] : null;
    if (typeof host === "string" && host && !LOCAL.test(host)) {
      throw new Error(`mutation check: network is blocked (${host})`);
    }
    return connect.apply(this, args);
  };
}
