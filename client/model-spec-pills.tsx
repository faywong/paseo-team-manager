import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  buildModelSpecPills,
  type MemberConfigSummaryInput,
  type ModelSpecPill,
} from "./team-state.ts";

export interface ModelSpecPillsRowProps {
  readonly spec: MemberConfigSummaryInput;
  readonly theme: PluginSurfaceProps["theme"];
  readonly compact?: boolean;
  readonly locale?: string;
  readonly rankLabel?: string;
  readonly isPrimaryRank?: boolean;
  readonly muted?: boolean;
}

export interface ModelPoolPillsListProps {
  readonly specs: readonly MemberConfigSummaryInput[];
  readonly theme: PluginSurfaceProps["theme"];
  readonly compact?: boolean;
  readonly locale?: string;
  readonly primaryLabel: string;
  readonly candidateLabel: (index: number) => string;
  readonly muted?: boolean;
}

export function ModelSpecPillsRow({
  spec,
  theme,
  compact = false,
  locale,
  rankLabel,
  isPrimaryRank = false,
  muted = false,
}: ModelSpecPillsRowProps) {
  const pills = useMemo(
    () => buildModelSpecPills(spec, locale),
    [spec, locale],
  );

  const styles = useMemo(
    () =>
      StyleSheet.create({
        row: {
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: compact ? 5 : 6,
        },
        pillBase: {
          borderRadius: 999,
          borderWidth: 1,
          paddingHorizontal: compact ? 7 : 8,
          paddingVertical: 2.5,
          maxWidth: "100%",
        },
        rankPrimaryPill: {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.statusSuccess,
        },
        rankCandidatePill: {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
        },
        modelPill: {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
        },
        secondaryPill: {
          backgroundColor: theme.colors.surface0,
          borderColor: theme.colors.border,
        },
        elevatedModePill: {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.statusWarning,
        },
        rankPrimaryText: {
          color: theme.colors.statusSuccess,
          fontSize: compact ? 11 : 11.5,
          fontWeight: "600",
        },
        rankCandidateText: {
          color: theme.colors.foregroundMuted,
          fontSize: compact ? 11 : 11.5,
          fontWeight: "500",
        },
        modelText: {
          color: muted ? theme.colors.foregroundMuted : theme.colors.foreground,
          fontSize: compact ? 11.5 : 12,
          fontWeight: "600",
        },
        secondaryText: {
          color: theme.colors.foregroundMuted,
          fontSize: compact ? 11 : 11.5,
          fontWeight: "500",
        },
        elevatedModeText: {
          color: theme.colors.statusWarning,
          fontSize: compact ? 11 : 11.5,
          fontWeight: "600",
        },
      }),
    [theme, compact, muted],
  );

  const renderPill = (pill: ModelSpecPill) => {
    const isModel = pill.kind === "model";
    const isElevatedMode = pill.kind === "mode" && Boolean(pill.elevated);
    return (
      <View
        key={pill.key}
        style={[
          styles.pillBase,
          isModel
            ? styles.modelPill
            : isElevatedMode
              ? styles.elevatedModePill
              : styles.secondaryPill,
        ]}
      >
        <Text
          numberOfLines={1}
          style={
            isModel
              ? styles.modelText
              : isElevatedMode
                ? styles.elevatedModeText
                : styles.secondaryText
          }
        >
          {pill.label}
        </Text>
      </View>
    );
  };

  return (
    <View style={styles.row}>
      {rankLabel ? (
        <View
          style={[
            styles.pillBase,
            isPrimaryRank ? styles.rankPrimaryPill : styles.rankCandidatePill,
          ]}
        >
          <Text
            numberOfLines={1}
            style={
              isPrimaryRank ? styles.rankPrimaryText : styles.rankCandidateText
            }
          >
            {rankLabel}
          </Text>
        </View>
      ) : null}
      {pills.map(renderPill)}
    </View>
  );
}

export function ModelPoolPillsList({
  specs,
  theme,
  compact = false,
  locale,
  primaryLabel,
  candidateLabel,
  muted = false,
}: ModelPoolPillsListProps) {
  const styles = useMemo(
    () =>
      StyleSheet.create({
        list: {
          gap: compact ? 5 : 6,
        },
      }),
    [compact],
  );

  if (specs.length === 0) {
    return null;
  }

  if (specs.length === 1) {
    return (
      <ModelSpecPillsRow
        spec={specs[0]}
        theme={theme}
        compact={compact}
        locale={locale}
        muted={muted}
      />
    );
  }

  return (
    <View style={styles.list}>
      {specs.map((spec, index) => (
        <ModelSpecPillsRow
          key={`${spec.provider}/${spec.model}#${index}`}
          spec={spec}
          theme={theme}
          compact={compact}
          locale={locale}
          rankLabel={index === 0 ? primaryLabel : candidateLabel(index + 1)}
          isPrimaryRank={index === 0}
          muted={muted}
        />
      ))}
    </View>
  );
}
