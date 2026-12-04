// A stand-in for a DGT-1 on Wi-Fi, for testing transport-wifi.js in Node. Its
// fetch() answers /api/hello and /api/cmd the way firmware 2.0.0 does, and
// /api/peek the way firmware 2.2.0 does, /api/vitals the way 2.3.0 does and /api/fast the way 2.5.0 does, with
// real Response objects, and can fail the ways a pod on Wi-Fi can. Errors use
// the names and messages Chrome uses, because the page shows them.

const aborted = () => new DOMException("The user aborted a request.", "AbortError");

export class FakeWifiPod {
  constructor() {
    this.reachable = true;      // false: nothing at the address, as on the wrong Wi-Fi network
    this.answers = true;        // false: requests are accepted and never answered
    this.hello = "DGT-1 fw=2.0.0 target_hz=100 window_s=5 pre=30 cols=9\r\n";
    this.helloStatus = 200;
    this.commandStatus = 200;
    this.peekStatus = 200;      // 404 is what a pod older than firmware 2.2 answers
    this.peekBytes = new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);   // idle, no rows
    this.commandDelayMs = null; // how long a command takes, when that differs from delayMs
    this.vitalsStatus = 200;    // 404 is what a pod older than firmware 2.3 answers
    this.vitalsText = "VITALS bat_v=3.92 bat_pct=71.4 rssi=-58\r\n";
    this.fastStatus = 404;      // what a pod answers that holds no fast recording, or is older than firmware 2.5
    this.fastBytes = new TextEncoder().encode("The pod holds no fast recording.\r\n");
    this.delayMs = 0;           // how long the pod takes to answer, as when it is recording
    this.pieceBytes = null;     // send each reply in pieces of this many bytes
    this.stallAfter = null;     // the reply stops after this many pieces and never ends
    this.requests = [];         // { method, path, body }
    this.commands = [];         // every command the pod received
    this.open = 0;              // exchanges going on now
    this.mostOpen = 0;
    this.fetch = (url, options = {}) => this.handle(new URL(url), options);
  }

  reply(command) {
    return command === "STATUS" ? "IDLE\r\n" : "State IDLE. Commands: ARM STATUS DUMP CANCEL INFO BENCH\r\n";
  }

  handle(url, { method = "GET", body = "", signal }) {
    // The part after "?" is kept only when there is one, as on a peek.
    this.requests.push({ method, path: url.pathname, body, ...(url.search ? { search: url.search } : {}) });
    this.open += 1;
    this.mostOpen = Math.max(this.mostOpen, this.open);
    let closed = false;
    const close = () => {
      if (!closed) this.open -= 1;
      closed = true;
    };
    return new Promise((resolve, reject) => {
      const fail = (error) => {
        close();
        reject(error);
      };
      if (signal?.aborted) return fail(aborted());
      signal?.addEventListener("abort", () => fail(aborted()), { once: true });
      if (!this.reachable) return fail(new TypeError("Failed to fetch"));
      if (!this.answers) return undefined;
      const command = method === "POST" && url.pathname.endsWith("/api/cmd");
      const peek = method === "GET" && url.pathname.endsWith("/api/peek");
      const vitals = method === "GET" && url.pathname.endsWith("/api/vitals");
      const fast = method === "GET" && url.pathname.endsWith("/api/fast");
      return setTimeout(() => {
        if (closed) return;
        let text = vitals ? this.vitalsText : this.hello;
        if (command) {
          const lines = String(body).split("\n").map((line) => line.trim().toUpperCase()).filter(Boolean);
          this.commands.push(...lines);
          text = lines.map((line) => this.reply(line)).join("");
        }
        const bytes = peek ? this.peekBytes : fast ? this.fastBytes : new TextEncoder().encode(text);
        const size = this.pieceBytes ?? Math.max(bytes.length, 1);
        const pieces = [];
        for (let at = 0; at < bytes.length; at += size) pieces.push(bytes.subarray(at, at + size));
        let delivered = 0;
        const stream = new ReadableStream({
          start: (controller) => {
            signal?.addEventListener("abort", () => {
              close();
              try {
                controller.error(aborted());
              } catch { /* already closed */ }
            }, { once: true });
          },
          pull: (controller) => {
            if (this.stallAfter !== null && delivered >= this.stallAfter) {
              return new Promise(() => {});      // nothing more ever comes
            }
            if (!pieces.length) {
              close();
              controller.close();
              return undefined;
            }
            controller.enqueue(pieces.shift());
            delivered += 1;
            return undefined;
          },
        }, { highWaterMark: 0 });
        resolve(new Response(stream, { status: command ? this.commandStatus : peek ? this.peekStatus : vitals ? this.vitalsStatus : fast ? this.fastStatus : this.helloStatus }));
      }, command && this.commandDelayMs !== null ? this.commandDelayMs : this.delayMs);
    });
  }
}
