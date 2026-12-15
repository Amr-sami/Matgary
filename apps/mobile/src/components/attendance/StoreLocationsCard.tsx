import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Location from "expo-location";
import { CrosshairIcon as Crosshair } from "phosphor-react-native/src/icons/Crosshair";
import { MapPinIcon as MapPin } from "phosphor-react-native/src/icons/MapPin";
import { PlusIcon as Plus } from "phosphor-react-native/src/icons/Plus";
import { TrashIcon as Trash } from "phosphor-react-native/src/icons/Trash";
import { ApiError, attendance } from "@matgary/api-client";

import { api } from "@/api/client";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Field } from "@/components/ui/Field";
import { Sheet } from "@/components/ui/Sheet";
import { t } from "@/i18n";
import { colors, fonts, radius, spacing } from "@/theme/tokens";
import { RTL_TEXT } from "@/theme/rtl";

type StoreLocation = attendance.StoreLocation;


/**
 * The owner/manager's store locations, managed the way the web settings page
 * does it (components/team/AttendanceSettingsEditor.tsx): a list with delete,
 * and an add form taking a name, a Google Maps link / "lat, lng" (or "use my
 * current location") and a radius. Replaces the one-tap "save where I stand"
 * shortcut (field report 2026-12-15).
 */
export function StoreLocationsCard({
  locations,
  loading,
}: {
  locations: StoreLocation[] | undefined;
  loading: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [radiusText, setRadiusText] = useState("100");
  const [error, setError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<StoreLocation | null>(null);

  const coords = attendance.parseMapsLocation(link);
  const radiusM = Number(radiusText);
  const radiusOk = Number.isInteger(radiusM) && radiusM >= 10 && radiusM <= 2000;

  // A pasted maps.app.goo.gl link carries no coordinates: the server follows
  // the redirect and the long URL replaces the field.
  const tried = useRef(new Set<string>());
  useEffect(() => {
    const s = link.trim();
    if (!attendance.isShortMapsLink(s) || coords || tried.current.has(s)) return;
    tried.current.add(s);
    let cancelled = false;
    setResolving(true);
    attendance
      .resolveMapLink(api, s)
      .then((url) => {
        if (!cancelled && url && url !== s) setLink(url);
      })
      .catch(() => {
        if (!cancelled) setError(t("app.team.attendanceSettings.toast.shortLinkFailed"));
      })
      .finally(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [link, coords]);

  const reset = () => {
    setName("");
    setLink("");
    setRadiusText("100");
    setError(null);
  };

  const useHere = async () => {
    setError(null);
    setLocating(true);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== Location.PermissionStatus.GRANTED) {
        setError(t("app.team.attendanceSettings.toast.geoDenied"));
        return;
      }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setLink(`${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`);
    } catch {
      setError(t("app.team.attendanceSettings.toast.geoDenied"));
    } finally {
      setLocating(false);
    }
  };

  const add = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new Error(t("app.team.attendanceSettings.toast.nameRequired"));
      if (!coords) throw new Error(t("app.team.attendanceSettings.toast.coordsRequired"));
      if (!radiusOk) throw new Error(t("mobile.attendance.locations.radiusRange"));
      await attendance.createLocation(api, {
        name: name.trim(),
        latitude: coords.latitude,
        longitude: coords.longitude,
        geofenceRadiusM: radiusM,
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["attendance", "locations"] });
      reset();
      setOpen(false);
    },
    onError: (e) => {
      setError(
        e instanceof ApiError ? e.message || t("app.team.attendanceSettings.toast.addFailed") : e instanceof Error ? e.message : t("app.team.attendanceSettings.toast.addFailed"),
      );
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => attendance.deleteLocation(api, id),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["attendance", "locations"] });
      setConfirmDelete(null);
    },
  });

  const list = locations ?? [];

  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <MapPin size={18} color={colors.accent} weight="fill" />
        <Text style={styles.title}>{t("app.team.attendanceSettings.locations.title")}</Text>
      </View>
      <Text style={styles.muted}>{t("app.team.attendanceSettings.locations.intro")}</Text>

      {loading ? <ActivityIndicator color={colors.accent} /> : null}
      {!loading && list.length === 0 ? (
        <Text style={styles.warn} testID="store-locations-empty">
          {t("mobile.attendance.locations.empty")}
        </Text>
      ) : null}
      {list.map((l) => (
        <View key={l.id} style={styles.row} testID={`store-location-${l.id}`}>
          <View style={styles.flex}>
            <Text style={styles.rowName}>{l.name}</Text>
            <Text style={styles.mutedSmall}>
              {t("mobile.attendance.locations.radius", { m: l.geofenceRadiusM })}
            </Text>
          </View>
          <Pressable
            onPress={() => setConfirmDelete(l)}
            hitSlop={10}
            accessibilityLabel={t("app.team.attendanceSettings.locations.deleteAria")}
            style={styles.iconBtn}
          >
            <Trash size={18} color={colors.danger} />
          </Pressable>
        </View>
      ))}

      <Button
        label={t("app.team.attendanceSettings.locations.addHeading")}
        icon={Plus}
        variant="outline"
        onPress={() => {
          reset();
          setOpen(true);
        }}
        testID="store-location-add"
      />

      <Sheet
        visible={open}
        onClose={() => {
          if (!add.isPending) setOpen(false);
        }}
        title={t("app.team.attendanceSettings.locations.addHeading")}
        primaryAction={{
          label: t("app.team.attendanceSettings.locations.addButton"),
          onPress: () => {
            setError(null);
            add.mutate();
          },
          loading: add.isPending,
          disabled: resolving || locating,
          testID: "store-location-save",
        }}
        secondaryAction={{ label: t("app.common.cancel"), onPress: () => setOpen(false) }}
        testID="store-location-sheet"
      >
        <View style={styles.form}>
          <Field
            label={t("app.team.attendanceSettings.locations.nameLabel")}
            placeholder={t("app.team.attendanceSettings.locations.namePlaceholder")}
            value={name}
            onChangeText={setName}
            maxLength={80}
            testID="store-location-name"
          />
          <Field
            label={t("app.team.attendanceSettings.locations.linkLabel")}
            placeholder={t("app.team.attendanceSettings.locations.linkPlaceholder")}
            value={link}
            onChangeText={(v) => {
              setError(null);
              setLink(v);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={500}
            ltr
            testID="store-location-link"
            error={link.trim() && !coords && !resolving ? t("app.team.attendanceSettings.locations.parseFailed") : null}
          />
          <Text style={styles.mutedSmall}>
            {resolving ? t("app.team.attendanceSettings.locations.resolvingShort") : t("mobile.attendance.locations.linkHelp")}
          </Text>
          {coords ? (
            <Text style={styles.ok} testID="store-location-coords">
              {coords.latitude.toFixed(6)}, {coords.longitude.toFixed(6)}
            </Text>
          ) : null}
          <Button
            label={t("app.team.attendanceSettings.locations.useMyLocation")}
            icon={Crosshair}
            variant="ghost"
            loading={locating}
            onPress={() => void useHere()}
            testID="store-location-here"
          />
          <Field
            label={t("app.team.attendanceSettings.locations.radiusLabel")}
            value={radiusText}
            onChangeText={(v) => setRadiusText(v.replace(/[^0-9]/g, ""))}
            keyboardType="number-pad"
            maxLength={4}
            ltr
            testID="store-location-radius"
            error={radiusText && !radiusOk ? t("mobile.attendance.locations.radiusRange") : null}
          />
          {error ? <Text style={styles.err}>{error}</Text> : null}
        </View>
      </Sheet>

      <Sheet
        visible={confirmDelete !== null}
        onClose={() => {
          if (!remove.isPending) setConfirmDelete(null);
        }}
        title={t("app.team.attendanceSettings.locations.deleteAria")}
        subtitle={confirmDelete?.name ?? ""}
        primaryAction={{
          label: t("app.common.delete"),
          onPress: () => confirmDelete && remove.mutate(confirmDelete.id),
          loading: remove.isPending,
          destructive: true,
        }}
        secondaryAction={{ label: t("app.common.cancel"), onPress: () => setConfirmDelete(null) }}
      >
        <Text style={styles.body}>{t("mobile.attendance.locations.deleteBody")}</Text>
        {remove.isError ? <Text style={styles.err}>{t("app.team.attendanceSettings.toast.deleteFailed")}</Text> : null}
      </Sheet>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 16, color: colors.text },
  muted: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary },
  mutedSmall: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary },
  warn: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 13, color: colors.warningStrong },
  ok: { fontFamily: fonts.semibold, fontSize: 13, color: colors.successStrong, textAlign: "left" },
  err: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 13, color: colors.danger },
  body: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 14, color: colors.text },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    backgroundColor: colors.neutralTint,
  },
  rowName: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 14, color: colors.text },
  flex: { flex: 1 },
  iconBtn: { padding: 6 },
  form: { gap: spacing.md },
});
