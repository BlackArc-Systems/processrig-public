import React, { useState } from "react";

const intervals = [5, 10, 15, 20, 30];
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad = (value) => String(value).padStart(2, "0");
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const supportedZones = Intl.supportedValuesOf?.("timeZone") ?? [];

function settings(schedule, timezone) {
  const cron = schedule?.cron ?? (schedule?.everyMinutes ? "@every " + schedule.everyMinutes + "m" : "*/15 * * * *");
  const common = { cron, timezone: timezone ?? schedule?.timezone ?? localZone ?? "UTC", interval: 15, minute: 0, time: "09:00", days: [1, 2, 3, 4, 5] };
  const interval = /^\*\/(\d+) \* \* \* \*$/.exec(cron);
  if (interval && intervals.includes(Number(interval[1]))) return { ...common, frequency: "minutes", interval: Number(interval[1]) };
  const hourly = /^(\d+) \* \* \* \*$/.exec(cron);
  if (hourly && Number(hourly[1]) < 60) return { ...common, frequency: "hourly", minute: Number(hourly[1]) };
  const calendar = /^(\d+) (\d+) \* \* (\*|[0-6](?:,[0-6])*|1-5)$/.exec(cron);
  if (calendar && Number(calendar[1]) < 60 && Number(calendar[2]) < 24) {
    const [, minute, hour, selected] = calendar;
    return { ...common, time: pad(hour) + ":" + pad(minute), frequency: selected === "*" ? "daily" : "weekly",
      days: selected === "*" || selected === "1-5" ? common.days : selected.split(",").map(Number) };
  }
  return { ...common, frequency: "advanced" };
}

export default function ScheduleFields({ schedule, timezone }) {
  const [values, setValues] = useState(() => settings(schedule, timezone));
  const change = (key, value) => setValues((previous) => ({ ...previous, [key]: value }));
  const [hour, minute] = values.time.split(":").map(Number);
  const patterns = {
    minutes: "*/" + values.interval + " * * * *",
    hourly: values.minute + " * * * *",
    daily: minute + " " + hour + " * * *",
    weekly: values.days.length ? minute + " " + hour + " * * " + [...values.days].sort().join(",") : "",
    advanced: values.cron,
  };
  return <>
    <label>Frequency<select value={values.frequency} onChange={(event) => change("frequency", event.target.value)}>
      <option value="minutes">Every few minutes</option><option value="hourly">Hourly</option>
      <option value="daily">Daily</option><option value="weekly">Selected days</option>
      <option value="advanced">Custom cron</option>
    </select></label>
    <label>Time zone<select name="timezone" value={values.timezone} onChange={(event) => change("timezone", event.target.value)}>
      {[...new Set(["UTC", values.timezone, ...supportedZones])].map((zone) => <option key={zone}>{zone}</option>)}
    </select></label>
    {values.frequency === "minutes" && <label>Interval<select value={values.interval} onChange={(event) => change("interval", Number(event.target.value))}>
      {intervals.map((value) => <option key={value} value={value}>{value} minutes</option>)}
    </select></label>}
    {values.frequency === "hourly" && <label>Minute of the hour<select value={values.minute} onChange={(event) => change("minute", Number(event.target.value))}>
      {Array.from({ length: 60 }, (_, value) => <option key={value} value={value}>:{pad(value)}</option>)}
    </select></label>}
    {["daily", "weekly"].includes(values.frequency) && <label>Start time<input type="time" required value={values.time} onChange={(event) => change("time", event.target.value)}/></label>}
    {values.frequency === "weekly" && <fieldset className="schedule-wide schedule-days">
      <legend>Run on</legend>
      {days.map((day, index) => <label key={day}><input type="checkbox" checked={values.days.includes(index)}
        onChange={(event) => change("days", event.target.checked ? [...values.days, index] : values.days.filter((value) => value !== index))}/>{day}</label>)}
      {!values.days.length && <small>Select at least one day.</small>}
    </fieldset>}
    {values.frequency === "advanced" ? <label>Cron expression<input name="cron" required value={values.cron}
      onChange={(event) => change("cron", event.target.value)}/></label> :
      <input type="hidden" name="cron" value={patterns[values.frequency]}/>}
  </>;
}
