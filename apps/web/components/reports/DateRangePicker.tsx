"use client";

import { getTodayRange, getYesterdayRange, getThisMonthRange } from "@/lib/utils";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { isRangeInverted, localDateString } from "@/lib/forms/dates";

interface DateRangePickerProps {
  startDate: string;
  endDate: string;
  onRangeChange: (start: string, end: string) => void;
}

export function DateRangePicker({ startDate, endDate, onRangeChange }: DateRangePickerProps) {
  const dict = useDictionary();
  const dr = dict.app.dateRange;
  // Local calendar day: `toISOString()` was the UTC day, so "Today" started
  // on yesterday's date between 00:00 and 02:00/03:00 Cairo time.
  const formatDateForInput = (date: Date) => localDateString(date);
  const inverted = isRangeInverted(startDate, endDate);

  const presets = [
    { key: "today", label: dr.today, getRange: getTodayRange },
    { key: "yesterday", label: dr.yesterday, getRange: getYesterdayRange },
    { key: "thisMonth", label: dr.thisMonth, getRange: getThisMonthRange },
  ];

  const inputCls =
    "w-full px-4 py-2.5 rounded-lg border bg-white text-text-primary focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent transition-colors";

  return (
    <div className="bg-white rounded-xl p-5 shadow-sm border border-border space-y-4">
      <div className="flex flex-wrap gap-2">
        {presets.map((preset) => (
          <button
            key={preset.key}
            onClick={() => {
              const { start, end } = preset.getRange();
              onRangeChange(formatDateForInput(start), formatDateForInput(end));
            }}
            className="px-4 py-2 rounded-lg text-sm font-medium bg-gray-50 border border-border text-text-secondary hover:bg-accent-light hover:border-accent hover:text-accent transition-all"
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-text-secondary mr-1">{dr.from}</label>
          <input
            type="date"
            value={startDate}
            max={endDate || undefined}
            aria-invalid={inverted || undefined}
            onChange={(e) => onRangeChange(e.target.value, endDate)}
            className={`${inputCls} ${inverted ? "border-danger" : "border-border"}`}
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-text-secondary mr-1">{dr.to}</label>
          <input
            type="date"
            value={endDate}
            min={startDate || undefined}
            aria-invalid={inverted || undefined}
            onChange={(e) => onRangeChange(startDate, e.target.value)}
            className={`${inputCls} ${inverted ? "border-danger" : "border-border"}`}
          />
        </div>
      </div>
      {inverted && (
        <p role="alert" className="text-xs text-danger">
          {dict.common.forms.dateRangeInverted}
        </p>
      )}
    </div>
  );
}
