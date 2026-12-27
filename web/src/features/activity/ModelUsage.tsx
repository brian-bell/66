import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { usagePeriods, usagePurposes, type ModelUsage as Report, type UsagePeriod, type UsageTotals } from "../../../../shared/contracts/model-usage.ts";
import { apiFetch } from "../../api/auth.ts";

const count = new Intl.NumberFormat();
const tokens = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const money = (value: number | null) => value === null ? "—" : value > 0 && value < .0001 ? `<${usd.format(.0001)}` : usd.format(value);

function dateRange({ from, to, timeZone }: Report) {
  const start = new Date(from);
  const end = new Date(Math.max(start.valueOf(), Date.parse(to) - 1));
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone }).formatRange(start, end);
}

function TokenCount({ value }: { value: number | null }) {
  return value === null ? "—" : <span title={count.format(value)}>{tokens.format(value)}</span>;
}

function ModelAmounts({ row }: { row: UsageTotals }) {
  return <><td>{count.format(row.requests)}</td><td><TokenCount value={row.input} /></td>
    <td><TokenCount value={row.output} /></td><td>{money(row.estimatedUsd)}</td></>;
}

function UsageResults({ data }: { data: Report }) {
  const { total, models, purposes, actual } = data;
  const unknown = total.requests - total.requestsWithTokens;
  return <>
    <p className="model-usage-range">{dateRange(data)}</p>
    {models.length ? <>
      <table className="model-usage-table model-usage-models" role="table" aria-label="Usage by model">
        <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Model</th><th scope="col">Requests</th><th scope="col">Input tokens</th>
          <th scope="col">Output tokens</th><th scope="col">Est. cost</th></tr></thead>
        <tbody role="rowgroup">{models.map((row) => <tr role="row" key={row.model}><th scope="row" role="rowheader">{row.model}</th><ModelAmounts row={row} /></tr>)}</tbody>
        <tfoot role="rowgroup"><tr role="row"><th scope="row" role="rowheader">Total</th><ModelAmounts row={total} /></tr></tfoot>
      </table>
      <div className="model-usage-purpose">
        <h4>By purpose, estimated</h4>
        <table className="model-usage-table" aria-label="Usage by purpose">
          <tbody>{purposes.map((row) => <tr key={row.purpose}><th scope="row">{usagePurposes[row.purpose]}</th>
            <td>{count.format(row.requests)} {row.requests === 1 ? "request" : "requests"}</td>
            <td>{money(row.estimatedUsd)}</td></tr>)}</tbody>
        </table>
      </div>
    </> : <p>No model requests recorded for this period.</p>}
    <dl className="model-usage-actual">
      <dt>Actual charges <span>Every app on the Cloudflare account</span></dt>
      <dd>{actual.usd === null ? "Unavailable" : money(actual.usd)}</dd>
    </dl>
    {actual.usd !== null && actual.partial && <p className="model-usage-note">Partial total from the completed hours Cloudflare reported.</p>}
    {models.length > 0 && <p className="model-usage-note">
      Estimated costs are for 66 only.{" "}
      {total.estimatedRequests < total.requests && `${count.format(total.requests - total.estimatedRequests)} without an estimate. `}
      {unknown > 0 && `${count.format(unknown)} without a token count${total.cutOff ? ` (${count.format(total.cutOff)} cut off)` : ""}.`}
    </p>}
  </>;
}

export function ModelUsage() {
  const [period, setPeriod] = useState<UsagePeriod>("30d");
  const { data, isError, refetch } = useQuery({
    queryKey: ["model-usage", period],
    async queryFn({ signal }): Promise<Report> {
      const response = await apiFetch(`/api/model-usage?period=${period}`, { signal });
      if (!response.ok) throw new Error("Model usage unavailable");
      return response.json();
    },
    refetchInterval: 30_000,
    retry: false,
  });
  return <section className="activity-surface model-usage" aria-labelledby="model-usage-heading">
    <div className="model-usage-header">
      <h3 id="model-usage-heading">Model usage</h3>
      <div role="group" aria-label="Usage period" className="model-usage-periods">
        {(Object.entries(usagePeriods) as [UsagePeriod, string][]).map(([value, label]) => (
          <button key={value} type="button" aria-pressed={value === period} onClick={() => setPeriod(value)}>{label}</button>
        ))}
      </div>
    </div>
    {data && <UsageResults data={data} />}
    {!data && !isError && <p className="model-usage-note" role="status">Loading model usage…</p>}
    {isError && <div className="model-usage-error" role="alert">
      <p>{data ? "Couldn’t refresh model usage." : "Couldn’t load model usage."}</p>
      <button className="activity-control" type="button" onClick={() => void refetch()}>Try again</button>
    </div>}
  </section>;
}
