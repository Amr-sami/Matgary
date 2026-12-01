"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ChartBlock } from "@matgary/api-client/endpoints/ai";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatMoney, formatNum } from "@/lib/ai-chat/state";
import { Card } from "./primitives";

// Same palette + chrome as components/insights/{TrendChart,CategoryPieChart}.
const PALETTE = ["#1203E3", "#5B4DEC", "#9C92F3", "#C7C0F8", "#1A1A1A"];
const GRID = "#EFEDF7";
const TICK = { fontSize: 10, fill: "#6B6B6B" };
const TOOLTIP_STYLE = {
  borderRadius: 8,
  border: "1px solid #E8E4DC",
  fontFamily: "var(--font-cairo)",
  fontSize: 12,
};

function compact(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return formatNum(v);
}

const toNumber = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function ChartBubble({ block }: { block: ChartBlock }) {
  const t = useDictionary().app.aiChat;
  const locale = useLocale() === "ar" ? "ar" : "en";
  const fmt = (v: unknown) => (block.currency ? formatMoney(toNumber(v), block.currency, locale) : formatNum(toNumber(v)));
  const first = block.series[0];
  const xKey = block.xKey ?? "";
  // Numeric series values may arrive as strings — coerce once.
  const data = block.data.map((row) => {
    const out: Record<string, string | number> = { ...row };
    for (const s of block.series) out[s.dataKey] = toNumber(row[s.dataKey]);
    return out;
  });

  let body: React.ReactNode;
  if (!first || data.length === 0) {
    body = <p className="text-sm text-text-secondary py-8 text-center">{t.chartEmpty}</p>;
  } else if (block.chartType === "pie" || block.chartType === "donut") {
    const nameKey = block.xKey ?? first.dataKey;
    body = (
      <ResponsiveContainer width="100%" height={240}>
        <PieChart>
          <Pie
            data={data}
            dataKey={first.dataKey}
            nameKey={nameKey}
            innerRadius={block.chartType === "donut" ? 55 : 0}
            outerRadius={90}
            paddingAngle={block.chartType === "donut" ? 2 : 0}
            stroke="#FFFFFF"
          >
            {data.map((_, i) => (
              <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
            ))}
          </Pie>
          <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => fmt(v)} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
        </PieChart>
      </ResponsiveContainer>
    );
  } else {
    const common = (
      <>
        <CartesianGrid stroke={GRID} vertical={false} />
        <XAxis dataKey={xKey} tick={TICK} tickLine={false} axisLine={false} reversed={locale === "ar"} />
        <YAxis
          tick={TICK}
          tickLine={false}
          axisLine={false}
          width={44}
          tickFormatter={(v: number) => compact(v)}
          orientation={locale === "ar" ? "right" : "left"}
        />
        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => fmt(v)} />
        {block.series.length > 1 ? <Legend wrapperStyle={{ fontSize: 12 }} /> : null}
      </>
    );
    const color = (i: number) => block.series[i]?.color ?? PALETTE[i % PALETTE.length]!;
    body = (
      <ResponsiveContainer width="100%" height={240}>
        {block.chartType === "bar" ? (
          <BarChart data={data}>
            {common}
            {block.series.map((s, i) => (
              <Bar key={s.dataKey} dataKey={s.dataKey} name={s.label} fill={color(i)} radius={[4, 4, 0, 0]} maxBarSize={32} />
            ))}
          </BarChart>
        ) : block.chartType === "area" ? (
          <AreaChart data={data}>
            {common}
            {block.series.map((s, i) => (
              <Area
                key={s.dataKey}
                type="monotone"
                dataKey={s.dataKey}
                name={s.label}
                stroke={color(i)}
                fill={color(i)}
                fillOpacity={0.12}
                strokeWidth={2}
              />
            ))}
          </AreaChart>
        ) : (
          <LineChart data={data}>
            {common}
            {block.series.map((s, i) => (
              <Line key={s.dataKey} type="monotone" dataKey={s.dataKey} name={s.label} stroke={color(i)} strokeWidth={2} dot={false} />
            ))}
          </LineChart>
        )}
      </ResponsiveContainer>
    );
  }

  return (
    <Card>
      <div className="space-y-0.5">
        <h3 dir="auto" className="font-semibold text-text-primary">{block.title}</h3>
        {block.description ? <p dir="auto" className="text-sm text-text-secondary">{block.description}</p> : null}
      </div>
      <div dir="ltr">{body}</div>
      {first && block.series.length === 1 ? <p className="text-xs text-text-secondary">{first.label}</p> : null}
    </Card>
  );
}
