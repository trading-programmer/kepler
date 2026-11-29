// Hello widget, the orbit side: a section in the orbit's column (on an ultrawide desk a window of its own) with the
// server's counter and a button. Runs in the orbit page after its own scripts; window.KeplerOrbit is the plugin API.
(() => {
  const plugin = "hello-widget";
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const widget = KeplerOrbit.registerWidget({
    plugin,
    id: "counter",
    title: "Hello",
    state: { count: null, error: null, busy: false },
    render: (s) => `<div class="hw">
      <span class="hw-n">${s.count == null ? "…" : esc(s.count)}</span>
      <button type="button" class="go" data-hw-add${s.busy ? " disabled" : ""}>+1</button>
      ${s.error ? `<div class="hw-err">${esc(s.error)}</div>` : ""}
    </div>`,
    events: {
      click(target) {
        if (!target.closest("[data-hw-add]")) return;
        widget.set({ busy: true, error: null });
        KeplerOrbit.send(plugin, "increment", { by: 1 })
          .then(({ count }) => widget.set({ count, busy: false }))
          .catch((e) => widget.set({ error: e.message, busy: false }));
      },
    },
  });

  // Another page counted: the number follows.
  KeplerOrbit.on(plugin, "count", ({ count }) => widget.set({ count }));

  KeplerOrbit.send(plugin, "count")
    .then(({ count }) => widget.set({ count }))
    .catch((e) => widget.set({ error: e.message }));
})();
