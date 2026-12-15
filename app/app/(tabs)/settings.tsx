import { useLocalSearchParams, useRouter } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { MistPanel } from '../../components/MistPanel'
import { MistScreenHero } from '../../components/MistScreenHero'
import { Screen } from '../../components/Screen'
import { colors, fonts, radii, spacing } from '../../constants/theme'
import { AnalyticsEvents, track } from '../../lib/analytics'
import { SHIPPED_LANGUAGES, type AppLanguage } from '../../lib/i18n'
import { deleteCloudAccount } from '../../lib/accountApi'
import { disconnectGoogle, fetchGoogleConnectUrl, fetchGoogleStatus } from '../../lib/googleApi'
import {
  ensureNotificationPermissions,
  maskHm,
  normalizeHm,
} from '../../lib/notifications'
import { DOW_LABELS, normalizeTypicalWeek } from '../../lib/scheduleDay'
import { dateLocale } from '../../lib/dateLocale'
import { format } from 'date-fns'
import { getSupabase, isSupabaseConfigured } from '../../lib/supabase'
import { useNovaStore } from '../../lib/store'
import { useT } from '../../lib/useT'
import { useIsPro } from '../../lib/pro'
import { searchCities, type CityHit } from '../../lib/weather'
import { ProPaywall } from '../../components/ProPaywall'
import { defaultTypicalWeek, type Dow, type WeekAnchor } from '../../types'

WebBrowser.maybeCompleteAuthSession()

const NATIVE_OAUTH_RETURN = 'wahrly://settings'

const MORNING_PRESETS = ['06:30', '07:00', '07:30', '08:00', '08:30', '09:00']
const EVENING_PRESETS = ['20:00', '20:30', '21:00', '21:30', '22:00', '22:30']
const BILL_LEAD_PRESETS = [0, 1, 3, 5, 7]
const BILL_TIME_PRESETS = ['08:00', '09:00', '10:00', '12:00', '18:00']
const WORK_START_PRESETS = ['08:00', '09:00', '10:00']
const WORK_END_PRESETS = ['17:00', '18:00', '19:00', '20:00']
const WEATHER_CITY_PRESETS = [
  'Kyiv, UA',
  'Warsaw, PL',
  'Berlin, DE',
  'London, GB',
  'New York, US',
  'Buenos Aires, AR',
  'Istanbul, TR',
  'Tbilisi, GE',
]
const ANCHOR_PRESET_KEYS = [
  { titleKey: 'settings.anchorDeepWork' as const, time: '09:30', durationMin: 90 },
  { titleKey: 'settings.anchorSport' as const, time: '19:00', durationMin: 60 },
  { titleKey: 'settings.anchorFamily' as const, time: '18:30', durationMin: 90 },
]

export default function SettingsScreen() {
  const router = useRouter()
  const tr = useT()
  const isPro = useIsPro()
  const params = useLocalSearchParams<{ google?: string }>()
  const settings = useNovaStore((s) => s.settings)
  const email = useNovaStore((s) => s.sessionEmail)
  const userId = useNovaStore((s) => s.sessionUserId)
  const updateSettings = useNovaStore((s) => s.updateSettings)
  const setForceMorningBrief = useNovaStore((s) => s.setForceMorningBrief)
  const setForceWeeklyBrief = useNovaStore((s) => s.setForceWeeklyBrief)
  const clearSession = useNovaStore((s) => s.clearSession)
  const wipeLocalData = useNovaStore((s) => s.wipeLocalData)
  const [name, setName] = useState(settings.name)
  const [morningTime, setMorningTime] = useState(settings.morningBriefTime || '08:00')
  const [eveningTime, setEveningTime] = useState(settings.eveningClearTime || '21:30')
  const [billRemindTime, setBillRemindTime] = useState(settings.billRemindTime || '09:00')
  const [workStart, setWorkStart] = useState(settings.workdayStart || '09:00')
  const [workEnd, setWorkEnd] = useState(settings.workdayEnd || '18:00')
  const [weekendStart, setWeekendStart] = useState(
    settings.typicalWeek?.weekendStart || '10:00',
  )
  const [weekendEnd, setWeekendEnd] = useState(settings.typicalWeek?.weekendEnd || '14:00')
  const [weekBlurb, setWeekBlurb] = useState(settings.typicalWeek?.blurb || '')
  const [oauthReady, setOauthReady] = useState(false)
  const [googleConnected, setGoogleConnected] = useState(false)
  const [googleEmail, setGoogleEmail] = useState<string | null>(null)
  const [googleBusy, setGoogleBusy] = useState(false)
  const [cityQuery, setCityQuery] = useState(settings.weatherCity || '')
  const [cityHits, setCityHits] = useState<CityHit[]>([])
  const [citySearching, setCitySearching] = useState(false)
  const citySearchSeq = useRef(0)

  const refreshGoogle = useCallback(async () => {
    if (!userId) return
    try {
      const status = await fetchGoogleStatus(userId)
      setOauthReady(status.configured)
      setGoogleConnected(status.connected)
      setGoogleEmail(status.email)
    } catch {
      setOauthReady(false)
      setGoogleConnected(false)
      setGoogleEmail(null)
    }
  }, [userId])

  useEffect(() => {
    setCityQuery(settings.weatherCity || '')
  }, [settings.weatherCity])

  useEffect(() => {
    const q = cityQuery.trim()
    if (q.length < 2 || q === (settings.weatherCity || '').trim()) {
      setCityHits([])
      setCitySearching(false)
      return
    }
    const seq = ++citySearchSeq.current
    setCitySearching(true)
    const timer = setTimeout(() => {
      void searchCities(q, tr.language || 'en')
        .then((hits) => {
          if (seq !== citySearchSeq.current) return
          setCityHits(hits)
        })
        .catch(() => {
          if (seq !== citySearchSeq.current) return
          setCityHits([])
        })
        .finally(() => {
          if (seq !== citySearchSeq.current) return
          setCitySearching(false)
        })
    }, 320)
    return () => clearTimeout(timer)
  }, [cityQuery, settings.weatherCity, tr.language])

  const requirePro = () => {
    if (isPro) return true
    Alert.alert(tr('pro.title'), tr('pro.upgradeBody'), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('pro.subscribe'), onPress: () => undefined },
    ])
    return false
  }

  const pickWeatherCity = (label: string, coords?: { lat: number; lon: number } | null) => {
    if (!requirePro()) return
    setCityQuery(label)
    setCityHits([])
    setCitySearching(false)
    updateSettings({
      weatherCity: label,
      weatherLat: coords?.lat ?? null,
      weatherLon: coords?.lon ?? null,
    })
  }

  const clearWeatherCity = () => {
    if (!requirePro()) return
    setCityQuery('')
    setCityHits([])
    setCitySearching(false)
    updateSettings({ weatherCity: '', weatherLat: null, weatherLon: null })
  }

  useEffect(() => {
    setMorningTime(settings.morningBriefTime || '08:00')
    setEveningTime(settings.eveningClearTime || '21:30')
    setBillRemindTime(settings.billRemindTime || '09:00')
    setWorkStart(settings.workdayStart || '09:00')
    setWorkEnd(settings.workdayEnd || '18:00')
    const tw = normalizeTypicalWeek(settings.typicalWeek)
    setWeekendStart(tw.weekendStart)
    setWeekendEnd(tw.weekendEnd)
    setWeekBlurb(tw.blurb)
  }, [
    settings.morningBriefTime,
    settings.eveningClearTime,
    settings.billRemindTime,
    settings.workdayStart,
    settings.workdayEnd,
    settings.typicalWeek,
  ])

  const typicalWeek = normalizeTypicalWeek(settings.typicalWeek)
  const locale = dateLocale(tr.language)
  const dowLabels = DOW_LABELS.map(({ key }) => ({
    key,
    short: format(new Date(2024, 0, 7 + key, 12), 'EEE', { locale }),
  }))

  const patchTypicalWeek = (patch: Partial<typeof typicalWeek>) => {
    updateSettings({
      typicalWeek: normalizeTypicalWeek({ ...typicalWeek, ...patch }),
    })
  }

  const toggleWorkDay = (dow: Dow) => {
    const next = [...typicalWeek.workDays] as typeof typicalWeek.workDays
    next[dow] = !next[dow]
    patchTypicalWeek({ workDays: next })
  }

  const addAnchor = (preset: (typeof ANCHOR_PRESET_KEYS)[0]) => {
    const id = `a_${Math.random().toString(36).slice(2, 8)}`
    const anchor: WeekAnchor = {
      id,
      title: tr(preset.titleKey),
      time: preset.time,
      durationMin: preset.durationMin,
      days: typicalWeek.workDays[2] ? [2, 4] : [1, 3], // Tue/Thu or Mon/Wed
    }
    patchTypicalWeek({ anchors: [...typicalWeek.anchors, anchor].slice(0, 6) })
  }

  const toggleAnchorDay = (anchorId: string, dow: Dow) => {
    patchTypicalWeek({
      anchors: typicalWeek.anchors.map((a) => {
        if (a.id !== anchorId) return a
        const has = a.days.includes(dow)
        return {
          ...a,
          days: has ? a.days.filter((d) => d !== dow) : [...a.days, dow].sort(),
        }
      }),
    })
  }

  const removeAnchor = (anchorId: string) => {
    patchTypicalWeek({ anchors: typicalWeek.anchors.filter((a) => a.id !== anchorId) })
  }

  useEffect(() => {
    refreshGoogle().catch(() => undefined)
  }, [refreshGoogle])

  useEffect(() => {
    if (params.google === 'connected') {
      Alert.alert(tr('home.connectGoogle'), tr('settings.googleHint'))
      refreshGoogle().catch(() => undefined)
      router.replace('/settings')
    } else if (params.google === 'error') {
      Alert.alert(tr('settings.google'), tr('settings.oauthSetupHint'))
      router.replace('/settings')
    }
  }, [params.google, refreshGoogle, router, tr])

  const saveName = () => {
    updateSettings({ name: name.trim() || settings.name })
    Alert.alert(tr('settings.alertSaved'), tr('settings.alertNameUpdated'))
  }

  const toggleNotifications = async (value: boolean) => {
    if (value) {
      const granted = await ensureNotificationPermissions()
      if (!granted && Platform.OS !== 'web') {
        Alert.alert(tr('settings.alertPermissions'), tr('settings.alertNotifDisabled'))
        updateSettings({ notificationsEnabled: false })
        return
      }
      if (Platform.OS === 'web') {
        Alert.alert(tr('settings.alertSavedMobile'), tr('settings.alertSavedMobileBody'))
      }
    }
    updateSettings({ notificationsEnabled: value })
  }

  const applyMorningTime = (value: string) => {
    if (!requirePro()) return
    const next = normalizeHm(value)
    if (!next) {
      Alert.alert(tr('settings.alertTime'), tr.tf('settings.alertTimeFmt', { example: '08:00' }))
      setMorningTime(settings.morningBriefTime || '08:00')
      return
    }
    setMorningTime(next)
    updateSettings({ morningBriefTime: next })
  }

  const applyEveningTime = (value: string) => {
    if (!requirePro()) return
    const next = normalizeHm(value)
    if (!next) {
      Alert.alert(tr('settings.alertTime'), tr.tf('settings.alertTimeFmt', { example: '21:30' }))
      setEveningTime(settings.eveningClearTime || '21:30')
      return
    }
    setEveningTime(next)
    updateSettings({ eveningClearTime: next })
  }

  const applyBillRemindTime = (value: string) => {
    if (!requirePro()) return
    const next = normalizeHm(value)
    if (!next) {
      Alert.alert(tr('settings.alertTime'), tr.tf('settings.alertTimeFmt', { example: '09:00' }))
      setBillRemindTime(settings.billRemindTime || '09:00')
      return
    }
    setBillRemindTime(next)
    updateSettings({ billRemindTime: next })
  }

  const applyWorkStart = (value: string) => {
    const next = normalizeHm(value)
    if (!next) {
      Alert.alert(tr('settings.alertTime'), tr.tf('settings.alertTimeFmt', { example: '09:00' }))
      setWorkStart(settings.workdayStart || '09:00')
      return
    }
    setWorkStart(next)
    updateSettings({ workdayStart: next })
  }

  const applyWorkEnd = (value: string) => {
    const next = normalizeHm(value)
    if (!next) {
      Alert.alert(tr('settings.alertTime'), tr.tf('settings.alertTimeFmt', { example: '18:00' }))
      setWorkEnd(settings.workdayEnd || '18:00')
      return
    }
    setWorkEnd(next)
    updateSettings({ workdayEnd: next })
  }

  const connectWithGoogle = async () => {
    if (!userId) {
      Alert.alert(tr('settings.googleSignInTitle'), tr('settings.googleSignInBody'))
      return
    }
    if (!oauthReady) {
      Alert.alert(tr('settings.googleAlmostTitle'), tr('settings.googleAlmostBody'))
      return
    }
    setGoogleBusy(true)
    try {
      const url = await fetchGoogleConnectUrl(userId)
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.location.href = url
        return
      }
      // Opens in-app browser and returns to wahrly://settings after Google Allow
      const result = await WebBrowser.openAuthSessionAsync(url, NATIVE_OAUTH_RETURN)
      if (result.type === 'success' && result.url) {
        const q = result.url.includes('google=connected')
          ? 'connected'
          : result.url.includes('google=error')
            ? 'error'
            : null
        if (q === 'connected') {
          await refreshGoogle()
          void track(AnalyticsEvents.googleConnect)
          Alert.alert(tr('settings.googleLinkedTitle'), tr('settings.googleLinkedBody'))
          router.replace('/settings')
        } else if (q === 'error') {
          Alert.alert(tr('settings.google'), tr('settings.googleConnectFail'))
        }
      }
    } catch (e) {
      Alert.alert(
        tr('settings.google'),
        e instanceof Error ? e.message : tr('settings.googleConnectFail'),
      )
    } finally {
      setGoogleBusy(false)
    }
  }

  const onDisconnectGoogle = async () => {
    if (!userId) return
    setGoogleBusy(true)
    try {
      await disconnectGoogle(userId)
      setGoogleConnected(false)
      setGoogleEmail(null)
      Alert.alert(tr('settings.googleDisconnectedTitle'), tr('settings.googleDisconnectedBody'))
    } catch (e) {
      Alert.alert(
        tr('settings.google'),
        e instanceof Error ? e.message : tr('settings.googleDisconnectFail'),
      )
    } finally {
      setGoogleBusy(false)
    }
  }

  const signOut = async () => {
    if (isSupabaseConfigured) {
      await getSupabase()?.auth.signOut()
    }
    clearSession()
    router.replace('/login')
  }

  const deleteAccount = () => {
    Alert.alert(tr('settings.deleteAccountTitle'), tr('settings.deleteAccountBody'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('settings.deleteAccountConfirm'),
        style: 'destructive',
        onPress: () => {
          void (async () => {
            let cloudFailed = false
            try {
              if (userId) {
                await disconnectGoogle(userId).catch(() => undefined)
              }
              if (isSupabaseConfigured) {
                const result = await deleteCloudAccount()
                if (!result.ok) cloudFailed = true
                // Drop local auth session after (or even if) remote delete.
                await getSupabase()?.auth.signOut().catch(() => undefined)
              }
            } catch {
              cloudFailed = true
            }
            wipeLocalData()
            clearSession()
            if (cloudFailed && isSupabaseConfigured) {
              Alert.alert(tr('settings.deleteAccount'), tr('settings.deleteAccountFail'))
            }
            router.replace('/login')
          })()
        },
      },
    ])
  }

  return (
    <Screen>
      <SafeAreaView style={styles.safe} edges={['top']}>
        <MistScreenHero
          title={tr('settings.title')}
          sub={email || tr('settings.localDemo')}
          chip={isPro ? tr('pro.badge') : tr('pro.freeBadge')}
          chipQuiet={!isPro}
        />

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <MistPanel emphasize title={tr('pro.title')} meta={tr('pro.sub')}>
            <ProPaywall />
            {!isPro ? <Text style={styles.limitsLine}>{tr('pro.freeLimits')}</Text> : null}
          </MistPanel>

          <MistPanel>
            <Text style={styles.rowTitle}>{tr('settings.yourName')}</Text>
            <View style={styles.nameRow}>
              <TextInput
                value={name}
                onChangeText={setName}
                style={[styles.input, styles.nameInput]}
                placeholderTextColor={colors.textDim}
              />
              <Pressable style={styles.btn} onPress={saveName}>
                <Text style={styles.btnText}>{tr('settings.saveName')}</Text>
              </Pressable>
            </View>
          </MistPanel>

          {SHIPPED_LANGUAGES.length > 1 ? (
            <MistPanel>
              <Text style={styles.rowTitle}>{tr('settings.language')}</Text>
              <Text style={styles.rowSub}>{tr('settings.languageSub')}</Text>
              <View style={styles.langWrap}>
                {SHIPPED_LANGUAGES.map((lang) => {
                  const on = settings.language === lang.code
                  return (
                    <Pressable
                      key={lang.code}
                      style={[styles.langChip, on && styles.langChipOn]}
                      onPress={() => updateSettings({ language: lang.code as AppLanguage })}
                    >
                      <Text style={[styles.langChipText, on && styles.langChipTextOn]}>
                        {lang.native}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>
            </MistPanel>
          ) : null}

          <MistPanel>
            <Text style={styles.rowTitle}>{tr('settings.google')}</Text>
            <Text style={styles.rowSub}>{tr('settings.googleHint')}</Text>
            {googleConnected ? (
              <>
                <Text style={styles.connected}>
                  {tr.tf('settings.connectedAs', { email: googleEmail || 'Google' })}
                </Text>
                <Pressable
                  style={[styles.btn, styles.btnGhost, googleBusy && { opacity: 0.5 }]}
                  onPress={onDisconnectGoogle}
                  disabled={googleBusy}
                >
                  <Text style={styles.btnGhostText}>{tr('settings.disconnect')}</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Pressable
                  style={[styles.googleBtn, googleBusy && { opacity: 0.5 }]}
                  onPress={connectWithGoogle}
                  disabled={googleBusy}
                >
                  <Text style={styles.googleBtnText}>
                    {googleBusy ? tr('settings.connecting') : tr('home.connectGoogle')}
                  </Text>
                </Pressable>
                {!oauthReady ? (
                  <Text style={styles.hint}>{tr('settings.oauthSetupHint')}</Text>
                ) : null}
              </>
            )}
          </MistPanel>

          <MistPanel>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{tr('settings.notifications')}</Text>
                <Text style={styles.rowSub}>{tr('settings.notificationsSub')}</Text>
              </View>
              <Switch
                value={settings.notificationsEnabled}
                onValueChange={toggleNotifications}
                trackColor={{ true: colors.accent, false: colors.bgSoft }}
              />
            </View>
          </MistPanel>

          <MistPanel>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{tr('settings.morningBrief')}</Text>
                <Text style={styles.rowSub}>
                  {isPro ? tr('settings.morningBriefSub') : tr('pro.featureLocked')}
                </Text>
              </View>
              <Switch
                value={isPro && settings.morningBriefEnabled}
                onValueChange={(v) => {
                  if (!isPro) {
                    Alert.alert(tr('pro.title'), tr('pro.upgradeBody'))
                    return
                  }
                  updateSettings({ morningBriefEnabled: v })
                }}
                trackColor={{ true: colors.accent, false: colors.bgSoft }}
              />
            </View>
            <View
              style={!isPro ? styles.proLockedBody : null}
              pointerEvents={isPro ? 'auto' : 'none'}
            >
            <Text style={styles.label}>{tr('settings.time')}</Text>
            <TextInput
              value={morningTime}
              onChangeText={(v) => setMorningTime(maskHm(v))}
              onEndEditing={() => applyMorningTime(morningTime)}
              placeholder="08:00"
              placeholderTextColor={colors.textDim}
              style={styles.input}
              editable={isPro}
              keyboardType="number-pad"
              maxLength={5}
              autoCapitalize="none"
            />
            <View style={styles.presets}>
              {MORNING_PRESETS.map((t) => (
                <Pressable
                  key={t}
                  style={[styles.chip, morningTime === t && styles.chipOn]}
                  onPress={() => applyMorningTime(t)}
                >
                  <Text style={[styles.chipText, morningTime === t && styles.chipTextOn]}>{t}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.label}>{tr('settings.weatherCity')}</Text>
            <TextInput
              value={cityQuery}
              onChangeText={setCityQuery}
              placeholder={tr('settings.weatherSearchPh')}
              placeholderTextColor={colors.textDim}
              style={styles.input}
              autoCapitalize="words"
              autoCorrect={false}
            />
            {citySearching ? (
              <View style={styles.cityStatus}>
                <ActivityIndicator size="small" color={colors.accent} />
                <Text style={styles.rowSub}>{tr('common.loading')}</Text>
              </View>
            ) : null}
            {cityHits.length > 0 ? (
              <View style={styles.cityList}>
                <Text style={styles.rowSub}>{tr('settings.weatherPick')}</Text>
                {cityHits.map((hit) => {
                  const sub = [hit.admin1, hit.country || hit.countryCode].filter(Boolean).join(', ')
                  const on = settings.weatherCity === hit.label
                  return (
                    <Pressable
                      key={`${hit.label}-${hit.lat}-${hit.lon}`}
                      style={[styles.cityRow, on && styles.cityRowOn]}
                      onPress={() => pickWeatherCity(hit.label, { lat: hit.lat, lon: hit.lon })}
                    >
                      <Text style={[styles.cityRowTitle, on && styles.cityRowTitleOn]}>
                        {hit.name}
                      </Text>
                      {sub ? (
                        <Text style={styles.cityRowSub}>{sub}</Text>
                      ) : null}
                    </Pressable>
                  )
                })}
              </View>
            ) : cityQuery.trim().length >= 2 &&
              !citySearching &&
              cityQuery.trim() !== (settings.weatherCity || '').trim() ? (
              <Text style={styles.rowSub}>{tr('settings.weatherNoResults')}</Text>
            ) : null}
            <View style={styles.presets}>
              {WEATHER_CITY_PRESETS.map((label) => {
                const on = settings.weatherCity === label
                const short = label.split(',')[0]
                return (
                  <Pressable
                    key={label}
                    style={[styles.chip, on && styles.chipOn]}
                    onPress={() => pickWeatherCity(label)}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{short}</Text>
                  </Pressable>
                )
              })}
              {settings.weatherCity ? (
                <Pressable style={styles.chip} onPress={clearWeatherCity}>
                  <Text style={styles.chipText}>{tr('common.clear')}</Text>
                </Pressable>
              ) : null}
            </View>
            <Text style={styles.rowSub}>{tr('settings.weatherCityHint')}</Text>
            </View>
            <Pressable
              style={styles.openRitual}
              onPress={() => {
                if (!isPro) {
                  Alert.alert(tr('pro.title'), tr('pro.upgradeBody'))
                  return
                }
                updateSettings({ lastMorningBriefDate: null })
                setForceMorningBrief(true)
                router.push('/home')
              }}
            >
              <Text style={styles.openRitualText}>{tr('settings.showNow')}</Text>
            </Pressable>
          </MistPanel>

          <MistPanel>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{tr('settings.eveningClear')}</Text>
                <Text style={styles.rowSub}>
                  {isPro ? tr('settings.eveningClearSub') : tr('pro.featureLocked')}
                </Text>
              </View>
              <Switch
                value={isPro && settings.eveningClearEnabled}
                onValueChange={(v) => {
                  if (!isPro) {
                    Alert.alert(tr('pro.title'), tr('pro.upgradeBody'))
                    return
                  }
                  updateSettings({ eveningClearEnabled: v })
                }}
                trackColor={{ true: colors.accent, false: colors.bgSoft }}
              />
            </View>
            <View
              style={!isPro ? styles.proLockedBody : null}
              pointerEvents={isPro ? 'auto' : 'none'}
            >
            <Text style={styles.label}>{tr('settings.time')}</Text>
            <TextInput
              value={eveningTime}
              onChangeText={(v) => setEveningTime(maskHm(v))}
              onEndEditing={() => applyEveningTime(eveningTime)}
              placeholder="21:30"
              placeholderTextColor={colors.textDim}
              style={styles.input}
              editable={isPro}
              keyboardType="number-pad"
              maxLength={5}
              autoCapitalize="none"
            />
            <View style={styles.presets}>
              {EVENING_PRESETS.map((t) => (
                <Pressable
                  key={t}
                  style={[styles.chip, eveningTime === t && styles.chipOn]}
                  onPress={() => applyEveningTime(t)}
                >
                  <Text style={[styles.chipText, eveningTime === t && styles.chipTextOn]}>{t}</Text>
                </Pressable>
              ))}
            </View>
            </View>
            <Pressable
              style={styles.openRitual}
              onPress={() => {
                if (!isPro) {
                  Alert.alert(tr('pro.title'), tr('pro.upgradeBody'))
                  return
                }
                router.push('/evening')
              }}
            >
              <Text style={styles.openRitualText}>{tr('settings.openEvening')}</Text>
            </Pressable>
          </MistPanel>

          <MistPanel>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{tr('settings.weeklyBrief')}</Text>
                <Text style={styles.rowSub}>
                  {isPro ? tr('settings.weeklyBriefSub') : tr('pro.featureLocked')}
                </Text>
              </View>
              <Switch
                value={isPro && settings.weeklyBriefEnabled !== false}
                onValueChange={(v) => {
                  if (!isPro) {
                    Alert.alert(tr('pro.title'), tr('pro.upgradeBody'))
                    return
                  }
                  updateSettings({ weeklyBriefEnabled: v })
                }}
                trackColor={{ true: colors.accent, false: colors.bgSoft }}
              />
            </View>
            <Pressable
              style={styles.openRitual}
              onPress={() => {
                if (!isPro) {
                  Alert.alert(tr('pro.title'), tr('pro.upgradeBody'))
                  return
                }
                updateSettings({ lastWeeklyBriefDate: null })
                setForceWeeklyBrief(true)
                router.push('/home')
              }}
            >
              <Text style={styles.openRitualText}>{tr('settings.showNow')}</Text>
            </Pressable>
          </MistPanel>

          <MistPanel>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{tr('settings.billReminders')}</Text>
                <Text style={styles.rowSub}>
                  {isPro ? tr('settings.billRemindersSub') : tr('pro.featureLocked')}
                </Text>
              </View>
              <Switch
                value={isPro && settings.billRemindersEnabled !== false}
                onValueChange={(v) => {
                  if (!isPro) {
                    Alert.alert(tr('pro.title'), tr('pro.upgradeBody'))
                    return
                  }
                  updateSettings({ billRemindersEnabled: v })
                }}
                trackColor={{ true: colors.accent, false: colors.bgSoft }}
              />
            </View>
            <View
              style={!isPro ? styles.proLockedBody : null}
              pointerEvents={isPro ? 'auto' : 'none'}
            >
            <Text style={styles.label}>{tr('settings.firstRemind')}</Text>
            <View style={styles.presets}>
              {BILL_LEAD_PRESETS.map((d) => {
                const on = (settings.billRemindLeadDays ?? 3) === d
                const label =
                  d === 0
                    ? tr('settings.dueDay')
                    : d === 1
                      ? tr('settings.dayBefore')
                      : tr.tf('settings.daysBefore', { n: d })
                return (
                  <Pressable
                    key={d}
                    style={[styles.chip, on && styles.chipOn]}
                    onPress={() => {
                      if (!requirePro()) return
                      updateSettings({ billRemindLeadDays: d })
                    }}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
                  </Pressable>
                )
              })}
            </View>
            <Text style={styles.label}>{tr('settings.then')}</Text>
            <View style={styles.presets}>
              {(
                [
                  { id: 'daily' as const, labelKey: 'settings.everyDayUntilPaid' as const },
                  { id: 'once' as const, labelKey: 'settings.onlyOnce' as const },
                ] as const
              ).map((opt) => {
                const on = (settings.billRemindCadence || 'daily') === opt.id
                return (
                  <Pressable
                    key={opt.id}
                    style={[styles.chip, on && styles.chipOn]}
                    onPress={() => {
                      if (!requirePro()) return
                      updateSettings({ billRemindCadence: opt.id })
                    }}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{tr(opt.labelKey)}</Text>
                  </Pressable>
                )
              })}
            </View>
            <Text style={styles.label}>{tr('settings.time')}</Text>
            <TextInput
              value={billRemindTime}
              onChangeText={(v) => setBillRemindTime(maskHm(v))}
              onEndEditing={() => applyBillRemindTime(billRemindTime)}
              placeholder="09:00"
              placeholderTextColor={colors.textDim}
              style={styles.input}
              editable={isPro}
              keyboardType="number-pad"
              maxLength={5}
              autoCapitalize="none"
            />
            <View style={styles.presets}>
              {BILL_TIME_PRESETS.map((t) => (
                <Pressable
                  key={t}
                  style={[styles.chip, billRemindTime === t && styles.chipOn]}
                  onPress={() => applyBillRemindTime(t)}
                >
                  <Text style={[styles.chipText, billRemindTime === t && styles.chipTextOn]}>
                    {t}
                  </Text>
                </Pressable>
              ))}
            </View>
            </View>
          </MistPanel>

          <MistPanel>
            <Text style={styles.rowTitle}>{tr('settings.workday')}</Text>
            <Text style={styles.rowSub}>{tr('settings.workdaySub')}</Text>
            <Text style={styles.label}>{tr('settings.start')}</Text>
            <TextInput
              value={workStart}
              onChangeText={(v) => setWorkStart(maskHm(v))}
              onEndEditing={() => applyWorkStart(workStart)}
              placeholder="09:00"
              placeholderTextColor={colors.textDim}
              style={styles.input}
              keyboardType="number-pad"
              maxLength={5}
              autoCapitalize="none"
            />
            <View style={styles.presets}>
              {WORK_START_PRESETS.map((t) => (
                <Pressable
                  key={t}
                  style={[styles.chip, workStart === t && styles.chipOn]}
                  onPress={() => applyWorkStart(t)}
                >
                  <Text style={[styles.chipText, workStart === t && styles.chipTextOn]}>{t}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.label}>{tr('settings.end')}</Text>
            <TextInput
              value={workEnd}
              onChangeText={(v) => setWorkEnd(maskHm(v))}
              onEndEditing={() => applyWorkEnd(workEnd)}
              placeholder="18:00"
              placeholderTextColor={colors.textDim}
              style={styles.input}
              keyboardType="number-pad"
              maxLength={5}
              autoCapitalize="none"
            />
            <View style={styles.presets}>
              {WORK_END_PRESETS.map((t) => (
                <Pressable
                  key={t}
                  style={[styles.chip, workEnd === t && styles.chipOn]}
                  onPress={() => applyWorkEnd(t)}
                >
                  <Text style={[styles.chipText, workEnd === t && styles.chipTextOn]}>{t}</Text>
                </Pressable>
              ))}
            </View>
          </MistPanel>

          <MistPanel>
            <Text style={styles.rowTitle}>{tr('settings.typicalWeek')}</Text>
            <Text style={styles.rowSub}>{tr('settings.typicalWeekSub')}</Text>
            <Text style={styles.label}>{tr('settings.workDays')}</Text>
            <View style={styles.presets}>
              {dowLabels.map(({ key, short }) => (
                <Pressable
                  key={key}
                  style={[styles.chip, typicalWeek.workDays[key] && styles.chipOn]}
                  onPress={() => toggleWorkDay(key)}
                >
                  <Text
                    style={[styles.chipText, typicalWeek.workDays[key] && styles.chipTextOn]}
                  >
                    {short}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.label}>{tr('settings.lightDays')}</Text>
            <View style={styles.presets}>
              {['10:00', '11:00'].map((t) => (
                <Pressable
                  key={`ws-${t}`}
                  style={[styles.chip, weekendStart === t && styles.chipOn]}
                  onPress={() => {
                    setWeekendStart(t)
                    patchTypicalWeek({ weekendStart: t })
                  }}
                >
                  <Text style={[styles.chipText, weekendStart === t && styles.chipTextOn]}>
                    {tr.tf('settings.hourStart', { t })}
                  </Text>
                </Pressable>
              ))}
              {['13:00', '14:00', '16:00'].map((t) => (
                <Pressable
                  key={`we-${t}`}
                  style={[styles.chip, weekendEnd === t && styles.chipOn]}
                  onPress={() => {
                    setWeekendEnd(t)
                    patchTypicalWeek({ weekendEnd: t })
                  }}
                >
                  <Text style={[styles.chipText, weekendEnd === t && styles.chipTextOn]}>
                    {tr.tf('settings.hourEnd', { t })}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.label}>{tr('settings.anchors')}</Text>
            <View style={styles.presets}>
              {ANCHOR_PRESET_KEYS.map((p) => (
                <Pressable key={p.titleKey} style={styles.chip} onPress={() => addAnchor(p)}>
                  <Text style={styles.chipText}>+ {tr(p.titleKey)}</Text>
                </Pressable>
              ))}
            </View>
            {typicalWeek.anchors.map((a) => (
              <View key={a.id} style={styles.anchorBlock}>
                <View style={styles.row}>
                  <Text style={styles.anchorTitle}>
                    {a.title} · {a.time} · {a.durationMin}m
                  </Text>
                  <Pressable onPress={() => removeAnchor(a.id)} hitSlop={8}>
                    <Text style={styles.dismiss}>{tr('settings.remove')}</Text>
                  </Pressable>
                </View>
                <View style={styles.presets}>
                  {dowLabels.map(({ key, short }) => (
                    <Pressable
                      key={`${a.id}-${key}`}
                      style={[styles.chip, a.days.includes(key) && styles.chipOn]}
                      onPress={() => toggleAnchorDay(a.id, key)}
                    >
                      <Text
                        style={[styles.chipText, a.days.includes(key) && styles.chipTextOn]}
                      >
                        {short}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}
            <Text style={styles.label}>{tr('settings.noteOptional')}</Text>
            <TextInput
              value={weekBlurb}
              onChangeText={setWeekBlurb}
              onEndEditing={() => patchTypicalWeek({ blurb: weekBlurb.trim() })}
              placeholder={tr('settings.notePlaceholder')}
              placeholderTextColor={colors.textDim}
              style={[styles.input, { minHeight: 64 }]}
              multiline
            />
            <Pressable
              onPress={() => patchTypicalWeek(defaultTypicalWeek())}
              style={{ alignSelf: 'flex-start', paddingVertical: 4 }}
            >
              <Text style={styles.dismiss}>{tr('settings.resetTypicalWeek')}</Text>
            </Pressable>
          </MistPanel>

          <MistPanel>
            <Text style={styles.label}>{tr('settings.aiTone')}</Text>
            <View style={styles.presets}>
              {(
                [
                  { id: 'friendly' as const, key: 'settings.toneFriendly' as const },
                  { id: 'concise' as const, key: 'settings.toneConcise' as const },
                  { id: 'coach' as const, key: 'settings.toneCoach' as const },
                ] as const
              ).map((tone) => (
                <Pressable
                  key={tone.id}
                  style={[styles.chip, settings.aiTone === tone.id && styles.chipOn]}
                  onPress={() => updateSettings({ aiTone: tone.id })}
                >
                  <Text
                    style={[styles.chipText, settings.aiTone === tone.id && styles.chipTextOn]}
                  >
                    {tr(tone.key)}
                  </Text>
                </Pressable>
              ))}
            </View>
          </MistPanel>

          <Pressable style={styles.signOut} onPress={signOut}>
            <Text style={styles.signOutText}>{tr('settings.signOut')}</Text>
          </Pressable>

          <Pressable style={styles.deleteAccount} onPress={deleteAccount}>
            <Text style={styles.deleteAccountText}>{tr('settings.deleteAccount')}</Text>
          </Pressable>

          <View style={styles.legalLinks}>
            <Pressable onPress={() => router.push('/terms')} style={styles.privacyLink}>
              <Text style={styles.privacyText}>{tr('settings.terms')}</Text>
            </Pressable>
            <Pressable onPress={() => router.push('/privacy')} style={styles.privacyLink}>
              <Text style={styles.privacyText}>{tr('settings.privacy')}</Text>
            </Pressable>
          </View>

          <Text style={styles.mode}>
            {isSupabaseConfigured ? tr('settings.supabaseConnected') : tr('settings.demoMode')}
            {oauthReady ? ' · Google OAuth ready' : ' · Google OAuth keys pending'}
          </Text>
        </ScrollView>
      </SafeAreaView>
    </Screen>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: 'transparent' },
  content: {
    paddingHorizontal: spacing.lg,
    gap: 8,
    paddingBottom: 120,
  },
  limitsLine: {
    color: colors.textMuted,
    fontFamily: fonts.body,
    fontSize: 13,
    lineHeight: 18,
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nameInput: { flex: 1, marginBottom: 0 },
  label: {
    color: colors.textMuted,
    fontFamily: fonts.bodyBold,
    fontSize: 11,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  input: {
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderRadius: radii.md,
    color: colors.text,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    fontFamily: fonts.body,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,110,102,0.14)',
  },
  btn: {
    alignSelf: 'flex-start',
    backgroundColor: colors.bgDeep,
    borderRadius: radii.full,
    paddingHorizontal: 14,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnGhost: {
    backgroundColor: 'transparent',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,110,102,0.22)',
  },
  btnText: { color: colors.textOnAccent, fontFamily: fonts.bodyBold, fontSize: 13 },
  btnGhostText: { color: colors.text, fontFamily: fonts.bodyBold, fontSize: 13 },
  googleBtn: {
    backgroundColor: colors.bgDeep,
    borderRadius: radii.full,
    paddingHorizontal: 16,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  googleBtnText: { color: colors.textOnAccent, fontFamily: fonts.bodyBold, fontSize: 15 },
  connected: { color: colors.accentStrong, fontFamily: fonts.bodyMedium, fontSize: 13 },
  hint: { color: colors.textMuted, fontFamily: fonts.body, fontSize: 12, lineHeight: 17 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowTitle: { color: colors.bgDeep, fontFamily: fonts.bodyBold, fontSize: 15 },
  rowSub: {
    color: colors.textMuted,
    marginTop: 1,
    fontFamily: fonts.body,
    fontSize: 13,
    lineHeight: 17,
  },
  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  cityStatus: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cityList: {
    gap: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,110,102,0.14)',
    borderRadius: radii.md,
    backgroundColor: 'rgba(255,255,255,0.55)',
    padding: 6,
  },
  cityRow: {
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: radii.sm,
  },
  cityRowOn: { backgroundColor: colors.accentSoft },
  cityRowTitle: { color: colors.text, fontFamily: fonts.bodyMedium, fontSize: 14 },
  cityRowTitleOn: { color: colors.accentStrong, fontFamily: fonts.bodyBold },
  cityRowSub: { color: colors.textMuted, fontFamily: fonts.body, fontSize: 11, marginTop: 1 },
  chip: {
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderRadius: radii.full,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,110,102,0.14)',
  },
  chipOn: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  chipText: { color: colors.textMuted, fontFamily: fonts.bodyMedium, fontSize: 12 },
  chipTextOn: { color: colors.accentStrong },
  langWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  langChip: {
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderRadius: radii.full,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,110,102,0.14)',
  },
  langChipOn: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  langChipText: { color: colors.textMuted, fontFamily: fonts.bodyMedium, fontSize: 12 },
  langChipTextOn: { color: colors.accentStrong, fontFamily: fonts.bodyBold },
  openRitual: {
    marginTop: 2,
    alignSelf: 'flex-start',
    backgroundColor: colors.bgDeep,
    borderRadius: radii.full,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  openRitualText: { color: colors.textOnAccent, fontFamily: fonts.bodyBold, fontSize: 12 },
  proLockedBody: {
    opacity: 0.42,
    gap: 6,
  },
  anchorBlock: {
    gap: 6,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(15,110,102,0.12)',
  },
  anchorTitle: { color: colors.text, fontFamily: fonts.bodyBold, fontSize: 13, flex: 1 },
  dismiss: { color: colors.textDim, fontFamily: fonts.bodyMedium, fontSize: 12 },
  signOut: {
    marginTop: 4,
    borderRadius: radii.full,
    borderWidth: 1,
    borderColor: colors.danger,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  signOutText: { color: colors.danger, fontFamily: fonts.bodyBold },
  deleteAccount: {
    marginTop: 8,
    borderRadius: radii.full,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
  deleteAccountText: {
    color: colors.danger,
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    textDecorationLine: 'underline',
  },
  legalLinks: { gap: 2, marginTop: 4 },
  privacyLink: { alignItems: 'center', paddingVertical: 6 },
  privacyText: {
    color: colors.accentStrong,
    fontFamily: fonts.bodyMedium,
    fontSize: 13,
  },
  mode: { color: colors.textDim, textAlign: 'center', fontSize: 11, fontFamily: fonts.body },
})
