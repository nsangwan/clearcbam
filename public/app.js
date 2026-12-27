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
    if (link && /^\/(?:api\/(?:v1\/)?)?checkout(?:\/|$)/.test(link.pathname) && isInternalSession())
      link.search = "?internal=1";
  });
}
async function restorePack(id, output, attempts = 1) {
  output.textContent = "Waiting for Polar to confirm your filing credits…";
  try {
    for (let i = 0; i < attempts; i++) {
      if (i) await new Promise(resolve => setTimeout(resolve, 2000));
      const res = await api("/api/pack", { id });
      if (res.available) {
        const count = res.credits || 1;
        output.textContent =
          count > 1
            ? count + " XML export credits ready. "
            : "Filing credit ready. ";
        const resume = make("a", "Open declaration", output);
        resume.href = "/#declarationForm";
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
      restorePack(id, $("#checkout-status"), 6);
    }
  }
  const dismiss = $("#checkout-success-dismiss");
  if (dismiss) dismiss.onclick = () => (checkoutBanner.hidden = true);
}
const cancelBanner = $("#checkout-canceled-banner");
if (cancelBanner) {
  if (["cancel", "canceled"].includes(new URLSearchParams(location.search).get("checkout"))) {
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
    if (leadForm.dataset.wiseForm === "pricing" && new URLSearchParams(location.search).get("wise") === "pass99")
      leadForm.elements.plan.value = "pass99";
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
  if (!r.ok) {
    const err = Error(
      v.error ||
        v.errors?.map((e) => e.id + " " + e.message).join(" ") ||
        "Unable to process data.",
    );
    err.status = r.status;
    err.payload = v;
    throw err;
  }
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
function batchEditor(openDeclaration) {
  const input = $("#batchText"),
    file = $("#batchFile"),
    run = $("#batchRun"),
    status = $("#batchStatus"),
    report = $("#batchReport"),
    results = $("#batchResults");
  function normalizeTabularPaste(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed || trimmed.startsWith("<") || trimmed.startsWith("{") || trimmed.startsWith("[")) return trimmed;
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length >= 2 && lines[0].includes("\t")) {
      return lines.map((line) => line.split("\t").map((c) => {
        const v = c.trim();
        return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }).join(",")).join("\n");
    }
    return trimmed;
  }
  function switchMode() {
    const batch = location.hash === "#batch";
    if ($("#modeTabs") && (batch || !$("#workspaceLayout")?.hidden)) $("#modeTabs").hidden = false;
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
      } = await api("/api/v1/batch-verify", normalizeTabularPaste(input.value));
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
      if (!flagged) {
        const open = make("button", "Open batch in Declaration for export", results);
        open.onclick = () => openDeclaration(input.value);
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
  batchEditor(async (csv) => {
    await initialWorkspace;
    location.hash = "declaration";
    pendingUploadFile = null;
    $("#file").value = "";
    $("#raw").value = csv;
    $("#ai").checked = false;
    $("#intakeLocale").value = "auto";
    showImport(true);
    $("#parse").click();
  });
  let rows = [],
    metadata = [],
    financeInputs = { etsPriceEur: "75", priceSource: "user_planning_scenario", fullYearComplete: false },
    declarationId = "decl-1",
    declRevision = 1,
    index = 0,
    revision = 0,
    source = "auto",
    pro = false,
    advisorRoomId = "",
    advisorLoaded = false,
    pendingUploadFile = null,
    timer,
    files = [];
  const result = $("#result"),
    status = $("#status"),
    download = $("#export"),
    financeCard = $("#financeCard"),
    chaseBtn = $("#chaseBtn"),
    chaseBox = $("#chaseBox"),
    workspaceLayout = $("#workspaceLayout"),
    uploadToggleBtn = $("#upload"),
    intakeSummary = $("#intakeSummary");

  function revealWorkspace() {
    if (workspaceLayout) workspaceLayout.hidden = false;
    if (uploadToggleBtn) uploadToggleBtn.hidden = false;
    if ($("#modeTabs")) $("#modeTabs").hidden = false;
  }

  function currentSnapshot() {
    return {
      schemaVersion: 2,
      declarationId,
      revision: declRevision,
      rows: rows.map((r) => ({ ...r })),
      metadata: rows.map((_, i) => metadata[i] || { rowId: "row-" + (i + 1) }),
      financeInputs: { ...financeInputs },
      updatedAt: new Date().toISOString(),
    };
  }

  function persistDeclarationIfUserData() {
    if (source === "auto" || source === "preset" || !rows.length) return;
    const snap = currentSnapshot();
    return fetch("/api/declaration", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...snap, expectedRevision: declRevision }),
    })
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (r.ok && body?.declaration?.revision) {
          declRevision = body.declaration.revision;
        } else if (r.status === 409 && body?.declaration?.rows?.length) {
          declarationId = body.declaration.declarationId || declarationId;
          declRevision = body.declaration.revision;
          load(
            body.declaration.rows,
            Math.min(index, body.declaration.rows.length - 1),
            -1,
            "import",
            body.declaration.metadata,
            body.declaration.financeInputs,
            true,
          );
        }
      })
      .catch(() => {});
  }

  function renderFinanceCard(fin) {
    if (!financeCard) return;
    if (!fin) {
      financeCard.hidden = true;
      return;
    }
    financeCard.hidden = false;
    financeCard.replaceChildren();
    const head = make("div", "", financeCard);
    head.className = "finance-head";
    make("span", "2026 Definitive Cost & Scope · v" + fin.datasetVersion, head);
    make(
      "span",
      fin.estimateStatus === "indicative_scenario"
        ? "Scenario (€" + fin.etsPriceEur + "/t)"
        : "Incomplete inputs",
      head,
    );

    const addLine = (label, val) => {
      const r = make("div", "", financeCard);
      r.className = "finance-row";
      make("span", label, r);
      make("strong", val, r);
    };

    const rowFin = fin.rows?.[index];
    if (rows.length > 1 && rowFin) {
      addLine(
        "Selected item (" + (index + 1) + "/" + rows.length + " · CN " + rowFin.cn + ")",
        rowFin.indicativeNetLiabilityEur !== null
          ? "€" + fmt(rowFin.indicativeNetLiabilityEur) + " net"
          : "Incomplete inputs",
      );
    }
    if (rowFin?.annexIIScope) {
      addLine(
        "Annex II scope",
        rowFin.annexIIScope === "direct_only"
          ? "Direct emissions only"
          : rowFin.annexIIScope === "electricity_mwh"
            ? "Electricity (MWh)"
            : "Direct + indirect",
      );
    }
    addLine(
      "Applicable surrender emissions",
      fin.totalApplicableEmissions !== null
        ? fmt(fin.totalApplicableEmissions) + " tCO₂e"
        : "Incomplete inputs",
    );
    addLine(
      "Free allocation adj. (Art. 31)",
      fin.totalFreeAllocationAdjustment !== null
        ? "−" + fmt(fin.totalFreeAllocationAdjustment) + " tCO₂e"
        : "Incomplete inputs",
    );
    addLine(
      "Indicative net CBAM liability",
      fin.totalIndicativeNetLiabilityEur !== null
        ? "€" + fmt(fin.totalIndicativeNetLiabilityEur)
        : "Incomplete inputs",
    );
    if (fin.totalDefaultScenarioLiabilityEur !== null) {
      addLine(
        "EU default-value comparison",
        "€" + fmt(fin.totalDefaultScenarioLiabilityEur),
      );
    }
    if (fin.totalDefaultVsActualDeltaEur !== null) {
      const deltaNum = Number(fin.totalDefaultVsActualDeltaEur);
      addLine(
        "Default vs. actual delta",
        (deltaNum >= 0 ? "+€" : "−€") + fmt(Math.abs(deltaNum)),
      );
    }
    if (Number(fin.totalClaimedCarbonCreditEur || 0) > 0) {
      addLine(
        "Claimed foreign carbon credit",
        "€" + fmt(fin.totalClaimedCarbonCreditEur) +
          (Number(fin.totalConfirmedCarbonCreditEur || 0) > 0
            ? " (verified)"
            : " (unverified — not deducted)"),
      );
    }
    if (fin.threshold) {
      addLine("Art. 2a 50t threshold", fin.threshold.status.replaceAll("_", " "));
    }
    if (Array.isArray(fin.missingInputs) && fin.missingInputs.length) {
      const box = make("div", "", financeCard);
      box.className = "finance-missing";
      make("strong", "Missing inputs for full 2026 calculation: ", box);
      make("span", fin.missingInputs.join("; "), box);
    }
  }

  function load(
    list,
    i = 0,
    sample = -1,
    origin = "import",
    metaList = null,
    finInputs = null,
    keepRevision = false,
  ) {
    source = origin;
    rows = list;
    if (origin !== "auto") {
      revealWorkspace();
    }
    metadata = Array.isArray(metaList)
      ? metaList
      : list.map((_, idx) => ({ rowId: "row-" + (idx + 1) }));
    if (finInputs) financeInputs = { ...financeInputs, ...finInputs };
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
      select.onchange = () =>
        load(rows, select.selectedIndex, -1, source, metadata, financeInputs, true);
    }
    if (window.ClearCBAMAdvisor?.notifyDeclarationChanged) {
      window.ClearCBAMAdvisor.notifyDeclarationChanged();
    }
    refresh(keepRevision);
  }
  const fmt = (v) =>
    Number(v).toLocaleString("en-GB", { maximumFractionDigits: 6 });
  function refresh(keepRevision = false) {
    rows[index] = values();
    setMassLabel(rows[index].cn === "27160000" ? "Quantity (MWh)" : "Net mass (t)");
    const id = ++revision;
    clearTimeout(timer);
    download.disabled = true;
    $("#pro").hidden = true;
    $("#ownData").hidden = true;
    if (chaseBtn) chaseBtn.hidden = true;
    if (chaseBox) chaseBox.hidden = true;
    status.textContent = "Checking…";
    status.className = "";
    $("#files").replaceChildren();
    $("#link").replaceChildren();
    files.forEach((x) => URL.revokeObjectURL(x));
    files = [];
    timer = setTimeout(async () => {
      try {
        const data = await api(
          "/api/verify",
          { rows, metadata, financeInputs },
          keepRevision ? "restore" : source,
        );
        if (id !== revision) return;
        result.replaceChildren();
        renderFinanceCard(data.finance);
        if (chaseBtn) chaseBtn.hidden = false;
        $("#pro").hidden = pro;
        const demo = source === "auto" || source === "preset";
        $("#ownData").hidden = !demo;
        download.classList.toggle("primary", !demo);
        download.textContent = demo
          ? "Compile sample bundle ↓"
          : "Compile Filing Bundle ↓";
        $("#proContext").textContent =
          "Export ClearCBAM XML draft, formula-live .xlsx audit workbook & management memo for $29 (once), $99/yr (12 exports), or Pro for unlimited.";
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
          if (errors.some(e => /CBAM-(17|19)\b/.test(e))) paymentLinks(result);
          if (!keepRevision) persistDeclarationIfUserData();
          return;
        }
        const incomplete2026 = data.finance?.estimateStatus === "incomplete_inputs";
        status.textContent =
          (demo ? "Sample · " : "") +
          (incomplete2026
            ? "22/22 arithmetic · Missing 2026 inputs"
            : "✓ 22 / 22 passed");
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
            " tCO₂e verified. Export ClearCBAM XML draft, formula-live .xlsx workbook & memo for $29 once, $99/yr, or Pro.";
        if (!keepRevision) await persistDeclarationIfUserData();
        if (id === revision) download.disabled = false;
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
    // P1-05: Direct factual edits invalidate prior verified_actual / carbonPriceVerified metadata
    if (metadata[index]) {
      if (metadata[index].emissionsBasis === "verified_actual") {
        metadata[index].emissionsBasis = "supplier_unverified";
      }
      metadata[index].carbonPriceVerified = false;
    }
    document.querySelectorAll(".selected").forEach((x) => {
      x.classList.remove("selected");
      x.setAttribute("aria-pressed", "false");
    });
    if (window.ClearCBAMAdvisor?.notifyDeclarationChanged) {
      window.ClearCBAMAdvisor.notifyDeclarationChanged();
    }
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

  function renderIntakeSummary(report) {
    if (!intakeSummary) return;
    intakeSummary.hidden = false;
    intakeSummary.replaceChildren();
    make(
      "strong",
      "Intake triage (" + report.sourceFormat + ") · " + report.totalRowsDetected + " row(s) detected",
      intakeSummary,
    );
    const pills = make("div", "", intakeSummary);
    pills.className = "triage-pills";
    const p1 = make("span", report.counts.inScope + " in-scope CBAM", pills);
    p1.className = "triage-pill ok";
    make("span", report.counts.exempt + " EU/exempt", pills).className = "triage-pill";
    make("span", report.counts.outOfScope + " non-CBAM", pills).className = "triage-pill";
    const p4 = make("span", report.counts.needsReview + " needs review", pills);
    p4.className = "triage-pill" + (report.counts.needsReview ? " warn" : "");

    if (report.normalizations?.length) {
      make(
        "p",
        "Normalized: " + report.normalizations.slice(0, 3).join(" · "),
        intakeSummary,
      );
    }
    if (report.warnings?.length) {
      make("p", "Notes: " + report.warnings.slice(0, 3).join(" · "), intakeSummary);
    }
    if (report.groups?.length > 1) {
      const grpWrap = make("div", "", intakeSummary);
      make("span", "Select declaration group: ", grpWrap);
      const sel = make("select", "", grpWrap);
      sel.setAttribute("aria-label", "Declaration group");
      report.groups.forEach((g) =>
        make(
          "option",
          (g.eori || "Missing EORI") +
            " · " +
            (g.period || "Missing period") +
            " · " +
            g.rows.length +
            " items (" +
            g.totalQuantity +
            " " +
            g.unit +
            ")",
          sel,
        ),
      );
      sel.onchange = () => {
        const g = report.groups[sel.selectedIndex];
        if (g) load(g.rows, 0, -1, "import", g.metadata);
      };
    }
  }

  $("#file").onchange = async (e) => {
    // Snapshot FileList synchronously before any async step
    const picked = Array.from(e.target.files || []);
    const file = picked[0];
    pendingUploadFile = null;
    if (!file) return;
    $("#issue").textContent = "";
    const lower = file.name.toLowerCase();
    const isBinary =
      lower.endsWith(".xlsx") ||
      lower.endsWith(".xls") ||
      lower.endsWith(".xlsm") ||
      lower.endsWith(".pdf");
    if (isBinary) {
      if (file.size > 12 * 1024 * 1024) {
        $("#issue").className = "";
        $("#issue").textContent = "Choose a workbook under 12 MB.";
        return;
      }
      pendingUploadFile = file;
      $("#raw").value = "";
      $("#issue").className = "info";
      $("#issue").textContent = "Checking " + file.name + "…";
      $("#parse").click();
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      $("#issue").className = "";
      $("#issue").textContent = "Choose a CSV or text file under 2 MB.";
      return;
    }
    try {
      const text = await file.text();
      const trimmed = text.trim();
      // P1-06 & P1-07: Route XML via #raw to /api/extract, and keep full File in pendingUploadFile for large CSV/JSON so >200KB files are NEVER truncated!
      if (lower.endsWith(".xml") || trimmed.startsWith("<")) {
        pendingUploadFile = null;
        $("#raw").value = text;
      } else {
        pendingUploadFile = file;
        $("#raw").value = text.length <= 50000 ? text : "";
      }
      $("#issue").className = "info";
      $("#issue").textContent =
        "Ready: " + file.name + " (" + Math.round(file.size / 1024) + " KB). Click Load & verify records.";
    } catch {
      $("#issue").className = "";
      $("#issue").textContent = "Could not read this file. Paste the records instead.";
    }
  };
  $("#raw").oninput = () => {
    pendingUploadFile = null;
  };
  let importing = false;
  $("#parse").onclick = async () => {
    if (importing) return;
    importing = true;
    $("#issue").textContent = "Reading…";
    try {
      const rawText = $("#raw").value;
      const locale = $("#intakeLocale")?.value || "auto";
      const useAi = $("#ai").checked;

      // Use /api/intake for binary files (.xlsx/.pdf) or large CSVs, unless XML or AI extraction is requested
      const isXmlText = rawText.trim().startsWith("<");
      if ((pendingUploadFile && !useAi && !isXmlText) || (rawText.trim() && !isXmlText && !useAi)) {
        const fd = new FormData();
        fd.append("locale", locale);
        if (pendingUploadFile) fd.append("file", pendingUploadFile);
        else fd.append("text", rawText);
        const res = await fetch("/api/intake", {
          method: "POST",
          headers: isInternalSession() ? { "X-PiStack-Internal": "1" } : {},
          body: fd,
        });
        const payload = await res.json();
        if (!res.ok) throw Error(payload.error || "Unable to parse upload.");
        const report = payload.report;
        renderIntakeSummary(report);
        pendingUploadFile = null;
        if (report.groups?.length) {
          const g = report.groups[0];
          load(g.rows, 0, -1, "import", g.metadata);
          $("#issue").textContent = "";
          if (matchMedia("(max-width: 850px)").matches) $(".report").scrollIntoView();
          return;
        }
        if (report.items?.length) {
          load(
            report.items.map((it) => it.row),
            0,
            -1,
            "import",
            report.items.map((it) => it.metadata),
          );
          $("#issue").textContent = "Loaded items requiring review — see triage notes above.";
          return;
        }
        throw Error("No shipment rows found in uploaded file.");
      }

      const data = await api("/api/extract", {
        text: rawText,
        ai: useAi,
      });
      if (intakeSummary) {
        intakeSummary.hidden = true;
        intakeSummary.replaceChildren();
      }
      load(data.rows);
      showImport(false);
      if (matchMedia("(max-width: 850px)").matches)
        $(".report").scrollIntoView();
      $("#issue").className = "";
      $("#issue").textContent = "";
      make("p", data.source + " · " + rows.length + " loaded", $("#pages"));
    } catch (e) {
      $("#issue").className = "";
      $("#issue").textContent = e.message;
    } finally {
      importing = false;
    }
  };

  async function deliverable(path, payload, origin) {
    const access = await api("/api/export/access", payload, origin);
    if (!access.available) throw Object.assign(Error(access.error), { status: 402 });
    return api(path, payload, origin);
  }

  function paymentLinks(parent) {
    const links = make("p", "", parent);
    const packA = make("a", "Get $29 Filing Pack ↗", links);
    packA.href = "/checkout/pack29";
    packA.target = "_blank";
    packA.rel = "noopener";
    links.append(" · ");
    const wiseA = make("a", "Wise B2B invoice", links);
    wiseA.href = "/pricing?wise=pack29#wise";
    links.append(" · ");
    const restoreA = make("a", "Restore checkout/order ID", links);
    restoreA.href = "/pricing#receipt";
    links.append(" · ");
    const keyA = make("a", "Validate Pro key", links);
    keyA.href = "/pricing#key";
  }

  if (chaseBtn) {
    chaseBtn.onclick = async () => {
      if (!chaseBox) return;
      chaseBtn.disabled = true;
      try {
        const res = await deliverable("/api/deliverables/chase", {
          deliverable: "chase",
          rows,
          metadata,
          financeInputs,
        });
        chaseBox.hidden = false;
        chaseBox.replaceChildren();
        const pre = make("pre", res.supplierChaseTxt, chaseBox);
        const copyBtn = make("button", "Copy follow-up email", chaseBox);
        copyBtn.type = "button";
        copyBtn.onclick = async () => {
          try {
            await navigator.clipboard.writeText(res.supplierChaseTxt);
            copyBtn.textContent = "Copied";
          } catch {
            copyBtn.textContent = "Select text above to copy";
          }
        };
        pre.scrollIntoView({ block: "nearest" });
      } catch (e) {
        chaseBox.hidden = false;
        chaseBox.textContent = e.message;
        if (e.status === 402) paymentLinks(chaseBox);
      } finally {
        chaseBtn.disabled = false;
      }
    };
  }

  // Lazy-loaded CBAM Advisor Drawer (zero React bytes on cold load)
  const openAdvisorBtn = $("#openAdvisor");
  const advisorDrawer = $("#advisorDrawer");
  function closeAdvisor() {
    if (!advisorDrawer) return;
    advisorDrawer.hidden = true;
    openAdvisorBtn?.setAttribute("aria-expanded", "false");
    openAdvisorBtn?.focus();
  }
  async function openAdvisor() {
    if (!advisorDrawer) return;
    advisorDrawer.hidden = false;
    openAdvisorBtn?.setAttribute("aria-expanded", "true");
    if (!advisorRoomId) {
      await workspace().catch(() => {});
    }
    if (!advisorRoomId) {
      advisorDrawer.textContent = "Workspace session unavailable. Reload the page to open the advisor.";
      return;
    }
    if (!advisorLoaded) {
      advisorDrawer.textContent = "Loading CBAM Advisor…";
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.type = "module";
        s.src = "/chat-island.js?v=2026122601";
        s.onload = resolve;
        s.onerror = () => reject(new Error("Could not load advisor."));
        document.head.append(s);
      });
      advisorLoaded = true;
      advisorDrawer.replaceChildren();
    }
    window.ClearCBAMAdvisor?.mount(advisorDrawer, {
      roomId: advisorRoomId,
      getDeclaration: currentSnapshot,
      onApplyDeclaration: (nextDecl) => {
        declarationId = nextDecl.declarationId || declarationId;
        declRevision = nextDecl.revision || declRevision + 1;
        load(
          nextDecl.rows,
          Math.min(index, nextDecl.rows.length - 1),
          -1,
          "edit",
          nextDecl.metadata,
          nextDecl.financeInputs,
          true,
        );
      },
      onClose: closeAdvisor,
    });
  }
  if (openAdvisorBtn) {
    openAdvisorBtn.onclick = () => {
      if (advisorDrawer?.hidden) openAdvisor().catch(() => {});
      else closeAdvisor();
    };
  }

  let hydratedInitial = false;
  async function workspace() {
    const w = await api("/api/workspace");
    pro = w.pro;
    if (w.advisorRoomId) advisorRoomId = w.advisorRoomId;
    if (!hydratedInitial) {
      hydratedInitial = true;
      if (w.savedDeclaration?.rows?.length) {
        declarationId = w.savedDeclaration.declarationId || "decl-1";
        declRevision = w.savedDeclaration.revision || 1;
        load(
          w.savedDeclaration.rows,
          0,
          -1,
          "import",
          w.savedDeclaration.metadata,
          w.savedDeclaration.financeInputs,
          true,
        );
      } else {
        rows = [record[start]];
        for (const x of form.querySelectorAll("input")) x.value = rows[0][x.name] || "";
      }
    }
    if (pro) $("#pro").hidden = true;
    $("#batchPro").hidden = pro;
    $("#quota").textContent = w.pro
      ? "Pro · Unlimited filing bundle exports"
      : w.packs
        ? w.packs + " filing bundle credit" + (w.packs === 1 ? "" : "s") + " available"
        : "Free verification unlimited · Filing bundle export starts at $29 (or $99/yr)";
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
  const refreshQuota = () =>
    workspace().catch(() => {
      if (!hydratedInitial) {
        hydratedInitial = true;
        rows = [record[start]];
      }
      $("#quota").textContent = "Workspace unavailable";
    });
  window.addEventListener("pack-ready", refreshQuota);
  window.addEventListener("focus", refreshQuota);
  const initialWorkspace = refreshQuota().finally(() => {
    $("#singlePanel").inert = false;
  });

  function b64ToBlob(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  download.onclick = async () => {
    if (importing) {
      $("#files").textContent = "Wait for the import to finish, then compile.";
      return;
    }
    const id = revision;
    download.disabled = true;
    $("#singlePanel").inert = true;
    $("#files").textContent = "Compiling filing bundle…";
    try {
      const {
        xml,
        csv,
        xlsxBase64,
        memoHtml,
        supplierChaseTxt,
        ...audit
      } = await deliverable(
        "/api/export",
        {
          rows,
          metadata,
          financeInputs,
          idempotencyKey: declarationId + "-rev-" + declRevision,
        },
        source === "auto" ? "preset" : source,
      );
      if (id !== revision) return;
      $("#files").replaceChildren();
      if (!xml) throw Error("Check the declaration first.");
      const primaryLinks = [
        ["EU Registry XML Draft", "clearcbam-draft.xml", new Blob([xml], { type: "application/xml" })],
        ...(xlsxBase64
          ? [[
              "Audit Workbook (Excel)",
              "clearcbam-audit-workbook.xlsx",
              b64ToBlob(
                xlsxBase64,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              ),
            ]]
          : []),
      ];
      const secondaryLinks = [
        ...(memoHtml
          ? [["Management Summary", "clearcbam-management-memo.html", new Blob([memoHtml], { type: "text/html" })]]
          : []),
        ...(supplierChaseTxt
          ? [["Supplier Follow-Up Draft", "clearcbam-supplier-chase.txt", new Blob([supplierChaseTxt], { type: "text/plain" })]]
          : []),
        ["Shipment CSV", "clearcbam.csv", new Blob([csv], { type: "text/csv" })],
        ["Audit Record", "clearcbam-audit.json", new Blob([JSON.stringify(audit, null, 2)], { type: "application/json" })],
      ];
      for (const [label, fname, blob] of primaryLinks) {
        const a = make("a", "↓ " + label, $("#files"));
        a.download = fname;
        a.href = URL.createObjectURL(blob);
        files.push(a.href);
      }
      if (secondaryLinks.length) {
        const more = make("details", "", $("#files"));
        more.className = "more-files";
        make("summary", "More formats (summary, supplier draft, CSV & audit record)", more);
        for (const [label, fname, blob] of secondaryLinks) {
          const a = make("a", "↓ " + label, more);
          a.download = fname;
          a.href = URL.createObjectURL(blob);
          files.push(a.href);
        }
      }
      if ($("#proContext"))
        $("#proContext").textContent =
          "Filing bundle compiled (ClearCBAM XML draft, formula-live .xlsx workbook, memo & CSV). Need more exports? $29 once, $99/yr (12 exports), or Pro.";
      refreshQuota();
    } catch (e) {
      if (id === revision) {
        const filesEl = $("#files");
        filesEl.replaceChildren();
        make("p", e.message, filesEl);
        if (e.status === 402) {
          paymentLinks(filesEl);
        }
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
