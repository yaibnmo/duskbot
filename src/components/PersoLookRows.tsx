import { useEffect, useState } from "react";

import {
  PLUSH_SHAPE_IDS, SHORT_ROLE_MAX, defaultPlushShape, setAvatarStyle, setPlushShape, setShortRole, setWorkingFaces,
  useAvatarStyle, usePlushShape, useShortRole, useWorkingFaces, type AvatarStyle, type PlushShapeId,
} from "@/lib/perso-look";
import { useStore, type Bot } from "@/state/store";
import { BotAvatar } from "./Avatar";
import { SettingRow, Switch } from "./SettingsPrimitives";
import { SettingsSelect } from "./SettingsSelect";

/** Settings > General > Appearance rows for the personal fork's OpenBot look. */

const SHAPE_LABEL: Record<PlushShapeId, string> = {
  cercle: "Cercle", galet: "Galet", squircle: "Squircle", capsule: "Capsule", triangle: "Triangle", hexagone: "Hexagone",
  nuage: "Nuage", goutte: "Goutte", carre: "Carré", losange: "Losange", pentagone: "Pentagone", fantome: "Fantôme",
  meduse: "Méduse", poulpe: "Poulpe",
};

export function AvatarStyleRow() {
  const style = useAvatarStyle();
  return (
    <SettingRow icon="picture" title="Style des avatars" subtitle="Les marques Dusk ou les peluches d'OpenBot. Une photo choisie pour un bot reste prioritaire.">
      <SettingsSelect variant="segmented" value={style} aria-label="Style des avatars"
        onChange={(event) => setAvatarStyle(event.target.value as AvatarStyle)}
        options={[{ value: "dusk", label: "Dusk" }, { value: "plush", label: "Peluche" }]} />
    </SettingRow>
  );
}

export function WorkingFacesRow() {
  const on = useWorkingFaces();
  const title = "Visages en direct";
  return (
    <SettingRow icon="sparkle" title={title} subtitle="Les avatars réfléchissent, dorment ou clignent selon ce que fait le bot.">
      <Switch checked={on} aria-label={title} onClick={() => setWorkingFaces(!on)} />
    </SettingRow>
  );
}

function RoleField({ botId, placeholder }: { botId: string; placeholder: string }) {
  const saved = useShortRole(botId);
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);
  const commit = () => { if (draft.trim() !== saved) setShortRole(botId, draft); };
  return (
    <input
      value={draft}
      maxLength={SHORT_ROLE_MAX}
      placeholder={placeholder}
      aria-label="Rôle court"
      data-short-role={botId}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.currentTarget.blur(); }
        if (event.key === "Escape") { setDraft(saved); event.currentTarget.blur(); }
      }}
      className="h-8 w-[9.5rem] rounded-[8px] border border-ink/[0.1] bg-transparent px-2.5 text-[13px] text-ink outline-none placeholder:text-ink-tertiary focus:border-ink/[0.25]"
    />
  );
}

function BotLookRow({ bot }: { bot: Bot }) {
  const shape = usePlushShape(bot.id);
  const plush = useAvatarStyle() === "plush";
  const fallback = defaultPlushShape(bot.id);
  return (
    <div data-bot-look={bot.id} className="flex min-w-0 items-center gap-3 py-1.5">
      <BotAvatar bot={bot} size={32} animated={false} trackPointer={false} />
      <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{bot.name}</span>
      {plush && (
        <SettingsSelect value={shape} aria-label={`Forme de ${bot.name}`}
          onChange={(event) => setPlushShape(bot.id, event.target.value as PlushShapeId)}
          options={PLUSH_SHAPE_IDS.map((id) => ({ value: id, label: id === fallback ? `${SHAPE_LABEL[id]} (auto)` : SHAPE_LABEL[id] }))} />
      )}
      <RoleField botId={bot.id} placeholder={bot.title?.trim().slice(0, SHORT_ROLE_MAX) || "Rôle court"} />
    </div>
  );
}

/** One line per bot: its plush shape and the short role shown beside its name in the sidebar. */
export function BotLookRows() {
  const { state } = useStore();
  const bots = state.bots.filter((bot) => !bot.hidden);
  if (!bots.length) return null;
  return (
    <>
      <SettingRow icon="team" title="Avatars et rôles des bots" subtitle={`Le rôle court s'affiche à côté du nom (${SHORT_ROLE_MAX} caractères max). Vide : le titre du bot s'il est court.`}>
        {null}
      </SettingRow>
      <div data-bot-look-list className="flex flex-col px-4 pb-2">
        {bots.map((bot) => <BotLookRow key={bot.id} bot={bot} />)}
      </div>
    </>
  );
}
