import { XMLParser, XMLValidator } from "fast-xml-parser";
import D from "decimal.js";
import { check, fields, normalize, type Row } from "./verifier";
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
function read(xml: string) {
  if (/<!/.test(xml) || XMLValidator.validate(xml) !== true)
    throw Error("Malformed XML");
  const doc = new XMLParser({
    parseTagValue: false,
    trimValues: false,
    maxNestedTags: 12,
  }).parse(xml);
  const root = doc.CBAMDeclaration ?? doc.QReport;
  const rows = normalize(
    [root.ImportedGoods].flat().map((g) => ({
      eori: root.Declarant.EORI,
      period: root.Period,
      cn: g.CommodityCode,
      origin: g.CountryOfOrigin,
      installation: g.Installation.ID,
      operator: g.Installation.Operator,
      mass: g.Quantity,
      direct: g.DirectEmissions,
      fuel: g.FuelMWh,
      electricity: g.IndirectEmissions.MWh,
      gridFactor: g.IndirectEmissions.GridFactor,
      precursorMass: g.Precursors.Tonnes,
      precursorEmissions: g.Precursors.Emissions,
      defaultEmissions: g.Precursors.Defaults,
      carbonPaid: g.CarbonPaidEUR,
      proof: g.Proof,
      see: g.ReportedSEE,
    })),
  );
  const parsedMass = rows.reduce((a, r) => a.plus(r.mass), new D(0));
  const parsedTotal = rows.reduce((a, r) => a.plus(check(r).total), new D(0));
  if (
    root.SummaryTotals.Quantity !== parsedMass.toFixed() ||
    root.SummaryTotals.TotalEmissions !== parsedTotal.toFixed()
  )
    throw Error("Summary mismatch");
  return rows;
}
export function compile(rows: Row[]) {
  const first = rows[0],
    root = first.period.includes("-") ? "QReport" : "CBAMDeclaration";
  const results = rows.map(check);
  if (
    rows.some(
      (r) =>
        r.period !== first.period ||
        r.eori !== first.eori ||
        (r.cn === "27160000") !== (first.cn === "27160000"),
    )
  )
    throw Error("Group by EORI, period and unit");
  if (results.some((x) => x.errors.length)) return { results };
  const sum = (values: string[]) =>
    values.reduce((a, b) => a.plus(b), new D(0)).toFixed();
  const mass = sum(rows.map((r) => r.mass)),
    total = sum(results.map((x) => x.total)),
    unit = first.cn === "27160000" ? "MWh" : "t";
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<${root}>
<Declarant><EORI>${first.eori}</EORI></Declarant><Period>${first.period}</Period>
${rows
  .map(
    (r, i) => `<ImportedGoods>
<CommodityCode>${r.cn}</CommodityCode><Category>${results[i].category}</Category><CountryOfOrigin>${r.origin}</CountryOfOrigin>
<Installation><ID>${escape(r.installation)}</ID><Operator>${escape(r.operator)}</Operator></Installation>
<Quantity unit="${unit}">${r.mass}</Quantity><FuelMWh>${r.fuel}</FuelMWh><DirectEmissions>${r.direct}</DirectEmissions>
<IndirectEmissions><MWh>${r.electricity}</MWh><GridFactor>${r.gridFactor}</GridFactor><Emissions>${results[i].indirect}</Emissions></IndirectEmissions>
<Precursors><Tonnes>${r.precursorMass}</Tonnes><Emissions>${r.precursorEmissions}</Emissions><Defaults>${r.defaultEmissions}</Defaults></Precursors>
<CarbonPaidEUR>${r.carbonPaid}</CarbonPaidEUR><Proof>${escape(r.proof)}</Proof><ReportedSEE>${r.see}</ReportedSEE><SEE>${results[i].intensity}</SEE>
</ImportedGoods>`,
  )
  .join("\n")}
<SummaryTotals><Quantity>${mass}</Quantity><TotalEmissions>${total}</TotalEmissions></SummaryTotals>
</${root}>`;
  const round = read(xml);
  if (
    JSON.stringify(round) !== JSON.stringify(rows) ||
    sum(round.map((r) => r.mass)) !== mass ||
    sum(round.map((r) => check(r).total)) !== total ||
    /&(?!(amp|lt|gt|quot|apos);)/.test(xml)
  )
    throw Error("Round trip failed");
  const csv = [
    fields.concat().join(",") + ",indirect,total,intensity",
    ...rows.map((r, i) =>
      [
        ...fields.map((k) => r[k]),
        results[i].indirect,
        results[i].total,
        results[i].intensity,
      ]
        .map(
          (v) => '"' + v.replace(/^[=+@-]/, "'$&").replaceAll('"', '""') + '"',
        )
        .join(","),
    ),
  ].join("\r\n");
  return { results, mass, total, unit, xml, csv };
}
export function validateXML(s: string) {
  const rows = read(s);
  if (compile(rows).xml !== s.trim().replaceAll("\r\n", "\n"))
    throw Error("Use an unmodified ClearCBAM draft");
  return rows;
}
