const $ = (s) => document.querySelector(s),
  form = $("#mill") ? $("form") : $("#declarationForm") || $("#singlePanel form"),
  record = JSON.parse(decodeURIComponent(document.body.dataset.record));
function isInternalSession() {
  if (navigator.webdriver || new URLSearchParams(location.search).get("internal") === "1")
    return true;
  try {
    return localStorage.getItem("pistack_internal") === "1";
  } catch {
    return false;
  }
}
if (!$("#mill")) {
  document.addEventListener("click", (event) => {
    const link = event.target.closest("a[href]");
    if (link && /^\/(?:api\/)?checkout(?:\/|$)/.test(link.pathname) && isInternalSession())
      link.search = "?internal=1";
  });
}
async function restorePack(id, output, attempts = 1) {
  output.textContent = "Checking your filing pack…";
  try {
    for (let i = 0; i < attempts; i++) {
      if (i) await new Promise(resolve => setTimeout(resolve, 2000));
      const res = await api("/api/pack", { id });
      if (res.available) {
        const count = res.credits || 1;
        output.textContent =
          count > 1
            ? count + " XML export credits ready. Return to your declaration to export."
            : "Filing pack ready. Return to your declaration to export.";
        window.dispatchEvent(new Event("pack-ready"));
        return;
      }
    }
    output.textContent = "No unused pack found yet. Check your ID or retry on Pricing after Polar confirms payment.";
  } catch {
    output.textContent = "Couldn’t check your pack. Try again on Pricing.";
  }
}
if ($("#recover")) $("#recover").onclick = () => {
  const id = $("#receipt").value.trim();
  $("#receipt").value = "";
  restorePack(id, $("#restored"));
};
const checkoutBanner = $("#checkout-success-banner");
if (checkoutBanner) {
  if (new URLSearchParams(location.search).get("checkout") === "success") {
    checkoutBanner.hidden = false;
    if (location.hash.startsWith("#pack=")) {
      const id = location.hash.slice(6);
      history.replaceState(null, "", location.pathname);
      checkoutBanner.querySelector("strong").textContent = "One-Time Filing Pack";
      restorePack(id, checkoutBanner.querySelector("p"), 6);
    } else if ($("#key")) $("#key").focus();
  }
  const dismiss = $("#checkout-success-dismiss");
  if (dismiss) dismiss.onclick = () => (checkoutBanner.hidden = true);
}
const cancelBanner = $("#checkout-canceled-banner");
if (cancelBanner) {
  if (new URLSearchParams(location.search).get("checkout") === "canceled") {
    cancelBanner.hidden = false;
  }
  const dismissCancel = $("#checkout-canceled-dismiss");
  if (dismissCancel) dismissCancel.onclick = () => (cancelBanner.hidden = true);
  const cancelForm = $("#cancel-feedback-form");
  const cancelStatus = $("#cancel-feedback-status");
  if (cancelForm && typeof cancelForm.querySelector === "function") {
    const noteInput = cancelForm.querySelector('input[name="note"]');
    cancelBanner.querySelectorAll?.("[data-cancel-reason]").forEach((btn) => {
      btn.onclick = () => {
        cancelBanner.querySelectorAll("[data-cancel-reason]").forEach((b) => b.classList.remove("selected"));
        btn.classList.add("selected");
        if (noteInput) {
          noteInput.value = btn.dataset.cancelReason;
          noteInput.focus();
        }
      };
    });
    cancelForm.onsubmit = async (event) => {
      event.preventDefault();
      const submit = cancelForm.querySelector("button[type='submit']");
      submit.disabled = true;
      cancelStatus.textContent = "Sending…";
      try {
        await api("/api/price-feedback", Object.fromEntries(new FormData(cancelForm)));
        cancelForm.hidden = true;
        cancelForm.reset();
        cancelStatus.textContent = "Thanks — Nitin will follow up directly.";
      } catch {
        cancelStatus.textContent = "Couldn’t send feedback. Check your email address and try again.";
        submit.disabled = false;
      }
    };
  }
}
let conversionConfigLoaded = false;
function hydrateConversionConfig() {
  if (conversionConfigLoaded || $("#mill") || typeof fetch !== "function") return;
  conversionConfigLoaded = true;
  Promise.resolve(fetch("/api/v1/config"))
    .then((r) => (r && r.ok ? r.json() : null))
    .then((cfg) => {
      if (!cfg) return;
      if (Array.isArray(cfg.currencies) && cfg.currencies.length > 0) {
        document.querySelectorAll?.("[data-wise-currency]").forEach((sel) => {
          const current = sel.value;
          sel.replaceChildren();
          cfg.currencies.forEach((ccy) => {
            const opt = document.createElement("option");
            opt.value = ccy;
            opt.textContent = ccy;
            sel.append(opt);
          });
          if (cfg.currencies.includes(current)) sel.value = current;
        });
      }
    })
    .catch(() => {});
}
function bindWiseForms() {
  const forms = document.querySelectorAll?.(".wise-invoice-form");
  if (!forms || !forms.length) return;
  hydrateConversionConfig();
  forms.forEach((leadForm) => {
    leadForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submitBtn = leadForm.querySelector('button[type="submit"]');
      const statusEl = leadForm.querySelector(".wise-status");
      if (submitBtn?.disabled) return;
      if (submitBtn) submitBtn.disabled = true;
      if (statusEl) {
        statusEl.className = "wise-status";
        statusEl.textContent = "Sending invoice request…";
      }
      try {
        const fd = new FormData(leadForm);
        const body = {
          email: String(fd.get("email") || "").trim(),
          company: String(fd.get("company") || "").trim(),
          plan: String(fd.get("plan") || "pro"),
          currency: String(fd.get("currency") || "EUR"),
          notes: String(fd.get("notes") || "").trim(),
          website: String(fd.get("website") || ""),
        };
        const headers = { "Content-Type": "application/json" };
        if (isInternalSession()) headers["X-PiStack-Internal"] = "1";
        const resp = await fetch("/api/v1/lead", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
          if (statusEl) {
            statusEl.className = "wise-status wise-error";
            statusEl.textContent =
              data.error ||
              "Could not submit invoice request. Check your entries or email nitin@pistacks.com.";
            if (data.mailtoHref) {
              statusEl.append(" ");
              const fallback = document.createElement("a");
              fallback.href = data.mailtoHref;
              fallback.textContent = "Open pre-filled email";
              statusEl.append(fallback);
            }
          }
          return;
        }
        leadForm.reset();
        if (statusEl) {
          statusEl.className = "wise-status wise-ok";
          statusEl.textContent =
            data.nextSteps ||
            "Invoice request sent. Expect a Wise B2B invoice within 1 business day.";
        }
      } catch {
        if (statusEl) {
          statusEl.className = "wise-status wise-error";
          statusEl.textContent =
            "Network error sending request. Email nitin@pistacks.com directly.";
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  });
}
bindWiseForms();
async function api(path, data, source) {
  const csv = path === "/api/v1/batch-verify";
  const r = await fetch(
    path,
    data !== undefined
      ? {
          method: "POST",
          headers: {
            ...(isInternalSession() && { "X-PiStack-Internal": "1" }),
            "content-type": csv ? "text/csv" : "application/json",
            ...(source && {
              "x-cbam-source": source,
              "x-cbam-page": location.pathname,
            }),
          },
          body: csv ? data : JSON.stringify(data),
        }
      : {},
  );
  const v = await r.json();
  if (!r.ok)
    throw Error(
      v.error ||
        v.errors?.map((e) => e.id + " " + e.message).join(" ") ||
        "Unable to process data.",
    );
  return v;
}
const values = () => Object.fromEntries(new FormData(form));
const make = (tag, text, parent) => {
  const el = document.createElement(tag);
  el.textContent = text;
  parent.append(el);
  return el;
};
function setMassLabel(text) {
  const label = form.elements.mass?.labels?.[0]?.firstChild;
  if (label?.nodeType === Node.TEXT_NODE) label.textContent = text;
}
if ($("#mill")) {
  $("#mill").textContent = [
    record.operator,
    record.installation,
    record.origin,
    record.cn,
    record.period,
  ].join(" · ");
  if (record.cn === "27160000")
    setMassLabel("Production (MWh)");
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const v = await api("/api/v1" + location.pathname, values());
      $("#message").textContent =
        "Certificate locked. " +
        v.total +
        " tCO₂e recorded. The importer can now view your data.";
      for (const x of form.elements) x.disabled = true;
    } catch (e) {
      $("#message").textContent = e.message;
    }
  };
} else if (form) editor();
function batchEditor() {
  const input = $("#batchText"),
    file = $("#batchFile"),
    run = $("#batchRun"),
    status = $("#batchStatus"),
    report = $("#batchReport"),
    results = $("#batchResults");
  function switchMode() {
    const batch = location.hash === "#batch";
    $("#singlePanel").hidden = batch;
    $("#batchPanel").hidden = !batch;
    for (const link of document.querySelectorAll(".modes a")) {
      if ((link.hash === "#batch") === batch)
        link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }
  window.addEventListener("hashchange", switchMode);
  switchMode();
  input.oninput = () => {
    file.value = "";
    report.hidden = true;
    status.textContent = "";
  };
  file.onchange = async () => {
    const upload = file.files[0];
    if (!upload) return;
    report.hidden = true;
    status.textContent = "";
    input.value = "";
    if (upload.size > 200000) {
      status.textContent = "Choose a CSV up to 200 KB.";
      return;
    }
    run.disabled = input.disabled = true;
    try {
      input.value = await upload.text();
    } catch {
      status.textContent = "Unable to read CSV.";
    } finally {
      run.disabled = input.disabled = false;
    }
  };
  run.onclick = async () => {
    run.disabled = input.disabled = file.disabled = true;
    status.textContent = "Checking shipments…";
    report.hidden = true;
    try {
      const {
        results: rows,
        total,
        flagged,
      } = await api("/api/v1/batch-verify", input.value);
      status.textContent = rows.length + " checked · " + flagged + " flagged";
      results.replaceChildren();
      make(
        "h2",
        total + " tCO₂e" + (flagged ? " · Provisional total" : " · Total"),
        results,
      );
      if (flagged)
        make(
          "p",
          "Includes flagged rows. Invalid emissions inputs count as zero. Correct the CSV and verify again.",
          results,
        );
      for (const row of rows) {
        const item = make("div", "", results);
        make(
          "strong",
          "Row " +
            row.row +
            " · CN " +
            (row.cn || "missing") +
            (row.errors.length ? " · Review" : " · Pass"),
          item,
        );
        make(
          "div",
          row.total + " tCO₂e · " + row.intensity + " " + row.intensityUnit,
          item,
        );
        for (const finding of row.errors)
          make("div", finding.id + " · " + finding.message, item).className =
            "error";
      }
      if ($("#batchProContext"))
        $("#batchProContext").textContent =
          rows.length +
          " shipments checked · " +
          total +
          " tCO₂e. Export EU Registry XML for $29 (once), $99/yr (12 exports), or Pro for unlimited.";
      report.hidden = false;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      run.disabled = input.disabled = file.disabled = false;
    }
  };
}
function editor() {
  batchEditor();
  let rows = [],
    index = 0,
    revision = 0,
    source = "auto",
    pro = false,
    timer,
    files = [];
  const result = $("#result"),
    status = $("#status"),
    download = $("#export");
  function load(list, i = 0, sample = -1, origin = "import") {
    source = origin;
    rows = list;
    index = i;
    document.querySelectorAll("[data-i]").forEach((b) => {
      const j = Number(b.dataset.i);
      b.classList.toggle("selected", j === sample);
      b.setAttribute("aria-pressed", j === sample);
    });
    for (const x of form.querySelectorAll("input"))
      x.value = rows[i][x.name] || "";
    $("#pages").replaceChildren();
    if (list.length > 1) {
      const select = make("select", "", $("#pages"));
      select.setAttribute("aria-label", "Goods record");
      list.forEach((r, j) =>
        make(
          "option",
          "Item " + (j + 1) + " / " + list.length + " · " + r.cn,
          select,
        ),
      );
      select.selectedIndex = i;
      select.onchange = () => load(rows, select.selectedIndex);
    }
    refresh();
  }
  const fmt = (v) =>
    Number(v).toLocaleString("en-GB", { maximumFractionDigits: 6 });
  function refresh() {
    rows[index] = values();
    setMassLabel(rows[index].cn === "27160000" ? "Quantity (MWh)" : "Net mass (t)");
    const id = ++revision;
    clearTimeout(timer);
    download.disabled = true;
    $("#pro").hidden = true;
    $("#ownData").hidden = true;
    status.textContent = "Checking…";
    status.className = "";
    $("#files").replaceChildren();
    $("#link").replaceChildren();
    files.forEach((x) => URL.revokeObjectURL(x));
    files = [];
    timer = setTimeout(async () => {
      try {
        const data = await api("/api/verify", rows, source);
        if (id !== revision) return;
        result.replaceChildren();
        $("#pro").hidden = pro;
        const demo = source === "auto" || source === "preset";
        $("#ownData").hidden = !demo;
        download.classList.toggle("primary", !demo);
        download.textContent = demo ? "Compile sample XML ↓" : "Compile XML ↓";
        $("#proContext").textContent = "Export EU Registry XML for $29 (once), $99/yr (12 exports), or Pro for unlimited.";
        const errors = data.results.flatMap((r, i) =>
          r.errors.map(
            (e) =>
              (rows.length > 1 ? "Item " + (i + 1) + " · " : "") +
              e.id +
              " " +
              e.message,
          ),
        );
        if (errors.length) {
          status.className = "bad";
          status.textContent = errors.length + " to review";
          errors.forEach((e) => (make("div", e, result).className = "error"));
          return;
        }
        status.textContent = (demo ? "Sample · " : "") + "✓ 22 / 22 passed";
        const r = data.results[index],
          row = rows[index];
        make(
          "div",
          rows.length > 1
            ? "Item embedded emissions"
            : "Total embedded emissions",
          result,
        ).className = "muted";
        const metric = make("div", fmt(r.total), result);
        metric.className = "metric";
        make("span", " tCO₂e", metric);
        make(
          "div",
          fmt(r.intensity) +
            " tCO₂e/" +
            data.unit +
            " · " +
            fmt(row.mass) +
            " " +
            data.unit +
            " of " +
            r.category.toLowerCase(),
          result,
        ).className = "muted";
        const track = make("div", "", result);
        track.className = "track";
        for (const [label, v, cls] of [
          ["Direct emissions", row.direct, "direct"],
          ["Indirect electricity", r.indirect, "indirect"],
          ["Precursors", row.precursorEmissions, "precursor"],
        ]) {
          const bar = make("div", "", track);
          bar.className = cls;
          bar.style.flex = Number(v);
          const line = make("div", "", result);
          line.className = "row";
          make("i", "", line).className = cls;
          make("span", label, line);
          make("b", fmt(v) + " tCO₂e", line);
        }
        if (rows.length > 1)
          make("p", "All items · " + data.total + " tCO₂e", result);
        if ($("#proContext"))
          $("#proContext").textContent =
            "22/22 checks passed · " +
            fmt(data.total) +
            " tCO₂e verified. Export EU Registry XML for $29 (once), $99/yr (12 exports), or Pro for unlimited.";
        download.disabled = false;
      } catch (e) {
        if (id === revision) {
          status.textContent = "Review";
          result.textContent = e.message;
          $("#pro").hidden = pro;
        }
      }
    }, 200);
  }
  form.onsubmit = (e) => e.preventDefault();
  form.oninput = () => {
    source = "edit";
    document.querySelectorAll(".selected").forEach((x) => {
      x.classList.remove("selected");
      x.setAttribute("aria-pressed", "false");
    });
    refresh();
  };
  document.querySelectorAll("[data-i]").forEach((btn) => {
    const i = Number(btn.dataset.i);
    btn.onclick = () => {
      load([record[i]], 0, i, "preset");
      if (matchMedia("(max-width: 850px)").matches)
        $(".report").scrollIntoView();
    };
  });
  const start = Number($(".samples").dataset.start);
  load([record[start]], 0, start, "auto");
  const panel = $("#import");
  function showImport(open) {
    panel.hidden = !open;
    $("#upload").setAttribute("aria-expanded", String(open));
    if (open) {
      $("#raw").focus();
      panel.scrollIntoView({ block: "center" });
    }
  }
  $("#ownData").onclick = () => showImport(true);
  $("#upload").onclick = () => showImport(panel.hidden);
  if (location.pathname === "/cbam-xml-validator") showImport(true);
  $("#file").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $("#issue").textContent = "";
    if (file.size > 200000) {
      $("#issue").textContent = "Choose a file under 200 KB.";
      return;
    }
    try {
      const text = await file.text();
      if (e.target.files[0] === file) $("#raw").value = text;
    } catch {
      $("#issue").textContent = "Could not read this file. Paste the records instead.";
    }
  };
  let importing = false;
  $("#parse").onclick = async () => {
    if (importing) return;
    importing = true;
    $("#issue").textContent = "Reading…";
    try {
      const data = await api("/api/extract", {
        text: $("#raw").value,
        ai: $("#ai").checked,
      });
      load(data.rows);
      showImport(false);
      if (matchMedia("(max-width: 850px)").matches)
        $(".report").scrollIntoView();
      $("#issue").textContent = "";
      make("p", data.source + " · " + rows.length + " loaded", $("#pages"));
    } catch (e) {
      $("#issue").textContent = e.message;
    } finally {
      importing = false;
    }
  };
  async function workspace() {
    const w = await api("/api/workspace");
    pro = w.pro;
    if (pro) $("#pro").hidden = true;
    $("#batchPro").hidden = pro;
    $("#quota").textContent = w.pro
      ? "Pro · Unlimited XML exports"
      : w.packs
        ? w.packs + " XML export credit" + (w.packs === 1 ? "" : "s") + " available"
        : "Free verification unlimited · XML export starts at $29 (or $99/yr)";
    $("#certs").replaceChildren();
    w.certificates.forEach(
      (r) =>
        (make(
          "button",
          "Load certificate · " + r.installation + " · " + r.period,
          $("#certs"),
        ).onclick = () => {
          load([r]);
          form.scrollIntoView();
        }),
    );
  }
  const refreshQuota = () => workspace().catch(() => ($("#quota").textContent = "Workspace unavailable"));
  window.addEventListener("pack-ready", refreshQuota);
  window.addEventListener("focus", refreshQuota);
  refreshQuota();
  download.onclick = async () => {
    if (importing) {
      $("#files").textContent = "Wait for the import to finish, then compile.";
      return;
    }
    const id = revision;
    download.disabled = true;
    $("#singlePanel").inert = true;
    $("#files").textContent = "Compiling…";
    try {
      const { xml, csv, ...audit } = await api(
        "/api/export",
        rows,
        source === "auto" ? "preset" : source,
      );
      if (id !== revision) return;
      $("#files").replaceChildren();
      if (!xml) throw Error("Check the declaration first.");
      for (const [ext, body] of [
        ["xml", xml],
        ["csv", csv],
        ["json", JSON.stringify(audit, null, 2)],
      ]) {
        const a = make("a", "↓ " + ext.toUpperCase(), $("#files"));
        a.download = "clearcbam." + ext;
        a.href = URL.createObjectURL(new Blob([body]));
        files.push(a.href);
      }
      if ($("#proContext"))
        $("#proContext").textContent =
          "XML, CSV and audit JSON compiled. Need more exports? $29 once, $99/yr (12 exports), or Pro for unlimited.";
      refreshQuota();
    } catch (e) {
      if (id === revision) {
        $("#files").textContent = e.message;
        download.disabled = false;
      }
    } finally {
      $("#singlePanel").inert = false;
      if (id === revision) $("#pro").hidden = pro;
    }
  };
  $("#invite").onclick = async () => {
    const link = $("#link");
    try {
      const { url } = await api("/api/invite", rows[index]);
      link.textContent = "Single use · expires in 7 days";
      const input = make("input", "", link);
      input.readOnly = true;
      input.value = url;
      input.setAttribute("aria-label", "Supplier URL");
      const copy = make("button", "Copy link", link);
      copy.onclick = async () => {
        input.select();
        try {
          await navigator.clipboard.writeText(url);
          copy.textContent = "Copied";
        } catch {
          copy.textContent = "Select and copy the URL";
        }
      };
    } catch (e) {
      link.textContent = e.message;
    }
  };
}
if ($("#activate"))
  $("#activate").onclick = async () => {
    const el = $("#activation");
    el.textContent = "Checking with Polar…";
    try {
      await api("/api/license", { key: $("#key").value.trim() });
      el.textContent = "Pro access confirmed. Open the verifier to export.";
    } catch (e) {
      el.textContent = e.message;
    }
    $("#key").value = "";
  };

document.querySelectorAll?.(".price-feedback form").forEach((feedback) => {
  feedback.onsubmit = async (event) => {
    event.preventDefault();
    const status = feedback.nextElementSibling;
    const submit = feedback.querySelector("button");
    submit.disabled = true;
    status.textContent = "Sending…";
    try {
      await api("/api/price-feedback", Object.fromEntries(new FormData(feedback)));
      feedback.hidden = true;
      feedback.reset();
      status.textContent = "Thanks — Nitin will follow up directly.";
    } catch {
      status.textContent = "Couldn’t send feedback. Check your email address and try again.";
      submit.disabled = false;
    }
  };
});
