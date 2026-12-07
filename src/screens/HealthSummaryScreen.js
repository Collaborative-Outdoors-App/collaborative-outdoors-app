import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Banner from '../components/MessageBanner';
import { colors, common } from '../styles/theme';
import { useCurrentUser } from '../auth/useCurrentUser';
import HealthSummaryController, { RANGES } from '../wearable/HealthSummary';
import { connectHealthConnect } from '../wearable/HealthConnectSource';

function Stat({ label, value, unit }) {
  return (
    <View style={[common.card, styles.stat]}>
      <Text style={styles.statValue}>{value ?? '—'}</Text>
      <Text style={styles.statLabel}>{unit ? `${label} (${unit})` : label}</Text>
    </View>
  );
}

export default function HealthSummaryScreen() {
  const me = useCurrentUser();
  const [days, setDays] = useState(7);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    if (!me.ready) return;
    let cancelled = false;
    setData(null);
    setError('');
    HealthSummaryController.load({ days, dateOfBirth: me.dateOfBirth })
      .then((r) => !cancelled && setData(r))
      .catch((e) => {
        console.log('HEALTH SUMMARY:', e.message);
        if (!cancelled) setError('Could not load your health data. Check that Health Connect access is allowed.');
      });
    return () => { cancelled = true; };
  }, [days, reload, me.ready, me.dateOfBirth]);

  const connect = async () => {
    setConnecting(true);
    setError('');
    const r = await connectHealthConnect();
    setConnecting(false);
    if (!r.ok) { setError(r.reason); return; }
    setReload((n) => n + 1);
  };

  const t = data?.totals;
  const withHr = data?.days?.filter((d) => d.avgHr !== null) || [];
  const maxBar = withHr.length ? Math.max(...withHr.map((d) => d.avgHr)) : 1;

  return (
    <ScrollView style={common.screen} contentContainerStyle={common.content}>
      <Text style={common.title}>Health summary</Text>

      <View style={styles.tabs}>
        {RANGES.map((r) => (
          <Pressable
            key={r.days}
            onPress={() => setDays(r.days)}
            accessibilityRole="button"
            style={[styles.tab, days === r.days && styles.tabOn]}
          >
            <Text style={[styles.tabText, days === r.days && styles.tabTextOn]}>{r.label}</Text>
          </Pressable>
        ))}
      </View>

      {data?.simulated ? (
        <Banner type="info" title="Sample data" text="Showing generated data. Connect Health Connect to see your own." />
      ) : data?.available ? (
        <Text style={styles.note}>Source: {data.source}</Text>
      ) : null}

      {data?.simulated && Platform.OS === 'android' ? (
        <Pressable onPress={connect} disabled={connecting} accessibilityRole="button" style={styles.connectBtn}>
          <Text style={styles.connectText}>{connecting ? 'Connecting…' : 'Use Health Connect data'}</Text>
        </Pressable>
      ) : null}

      {error ? <Banner type="error" title="Problem" text={error} /> : null}
      {data && !data.available ? <Banner type="warning" title="No health source" text="Connect a health source to see your summary." /> : null}
      {!data && !error ? <ActivityIndicator color={colors.primary} /> : null}

      {t ? (
        <>
          <View style={styles.grid}>
            <Stat label="Avg heart rate" value={t.avgHr} unit="bpm" />
            <Stat label="Resting (low)" value={t.restingHr} unit="bpm" />
            <Stat label="Peak" value={t.peakHr} unit="bpm" />
            <Stat label="Steps" value={t.steps === null ? null : t.steps.toLocaleString()} />
            <Stat label="Distance" value={t.distanceKm} unit="km" />
            <Stat label="Active time" value={t.activeMinutes} unit="min" />
          </View>

          {data.peakPctOfMax ? (
            <Text style={styles.note}>
              Your peak was {data.peakPctOfMax}% of your estimated max heart rate ({data.maxHr} bpm).
            </Text>
          ) : null}

          <Text style={common.section}>AVERAGE HEART RATE BY DAY</Text>
          <View style={[common.card, styles.chart]}>
            {data.days.map((d) => (
              <View key={d.date} style={styles.barCol}>
                <View style={[styles.bar, { height: d.avgHr === null ? 2 : Math.max(4, (d.avgHr / maxBar) * 110), opacity: d.avgHr === null ? 0.25 : 1 }]} />
                {days <= 7 ? <Text style={styles.barLabel}>{d.date.slice(8)}</Text> : null}
              </View>
            ))}
          </View>
          {!withHr.length ? <Text style={styles.note}>No heart-rate data in this period.</Text> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: 8 },
  tab: { paddingVertical: 8, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  tabOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tabText: { fontSize: 14, fontWeight: '600', color: colors.ink },
  tabTextOn: { color: '#FFFFFF' },
  connectBtn: { alignSelf: 'flex-start', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 10, backgroundColor: colors.primary },
  connectText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  stat: { width: '47%', gap: 4 },
  statValue: { fontSize: 24, fontWeight: '700', color: colors.ink },
  statLabel: { fontSize: 13, color: colors.stone },
  note: { fontSize: 14, color: colors.stone },
  chart: { flexDirection: 'row', alignItems: 'flex-end', height: 150, gap: 3 },
  barCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
  bar: { width: '80%', backgroundColor: colors.primary, borderRadius: 4 },
  barLabel: { fontSize: 11, color: colors.stone },
});
