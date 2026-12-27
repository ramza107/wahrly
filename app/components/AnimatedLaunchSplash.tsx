import { LinearGradient } from 'expo-linear-gradient'
import { useEffect } from 'react'
import { Dimensions, Image, StyleSheet, View } from 'react-native'
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated'

const ART = require('../assets/splash/launch-mist-glass.png')
const { width: SCREEN_W } = Dimensions.get('window')

type Props = {
  /** When true, play exit fade then call onFinished. */
  ready: boolean
  onFinished?: () => void
}

/**
 * Brand launch — teal mist field, mark + wordmark, slow settle and a light sweep.
 */
export function AnimatedLaunchSplash({ ready, onFinished }: Props) {
  const enter = useSharedValue(0)
  const drift = useSharedValue(0)
  const shimmer = useSharedValue(0)
  const progress = useSharedValue(0)
  const exit = useSharedValue(1)

  useEffect(() => {
    enter.value = withTiming(1, { duration: 1200, easing: Easing.out(Easing.cubic) })
    drift.value = withTiming(1, { duration: 4800, easing: Easing.inOut(Easing.sin) })
    shimmer.value = withDelay(
      600,
      withRepeat(
        withTiming(1, { duration: 2600, easing: Easing.inOut(Easing.quad) }),
        -1,
        false,
      ),
    )
    progress.value = withTiming(0.72, { duration: 2200, easing: Easing.out(Easing.cubic) })
    return () => {
      cancelAnimation(drift)
      cancelAnimation(shimmer)
    }
  }, [drift, enter, progress, shimmer])

  useEffect(() => {
    if (!ready) return
    progress.value = withTiming(1, { duration: 420, easing: Easing.out(Easing.cubic) })
    const t = setTimeout(() => {
      exit.value = withTiming(0, { duration: 640, easing: Easing.inOut(Easing.cubic) }, (finished) => {
        if (finished && onFinished) runOnJS(onFinished)()
      })
    }, 360)
    return () => clearTimeout(t)
  }, [ready, exit, onFinished, progress])

  const sceneStyle = useAnimatedStyle(() => {
    const scale = interpolate(enter.value, [0, 1], [1.04, 1]) + interpolate(drift.value, [0, 1], [0, 0.018])
    return {
      opacity: interpolate(enter.value, [0, 0.18, 1], [0, 1, 1]) * exit.value,
      transform: [{ scale }],
    }
  })

  const shimmerStyle = useAnimatedStyle(() => {
    const x = interpolate(shimmer.value, [0, 1], [-SCREEN_W * 0.6, SCREEN_W * 0.85])
    return {
      opacity: interpolate(enter.value, [0.45, 1], [0, 0.35]) * exit.value,
      transform: [{ translateX: x }, { rotate: '-16deg' }],
    }
  })

  const barWrapStyle = useAnimatedStyle(() => ({
    opacity: interpolate(enter.value, [0.5, 1], [0, 1]) * exit.value,
  }))

  const barFillStyle = useAnimatedStyle(() => ({
    width: 132 * Math.max(0.08, progress.value),
  }))

  return (
    <View style={styles.root} pointerEvents="none">
      <Animated.View style={[styles.scene, sceneStyle]}>
        <Image source={ART} style={styles.art} resizeMode="cover" accessibilityIgnoresInvertColors />
        <Animated.View style={[styles.shimmerSweep, shimmerStyle]}>
          <LinearGradient
            colors={['transparent', 'rgba(255,255,255,0.16)', 'transparent']}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFillObject}
          />
        </Animated.View>
      </Animated.View>

      <Animated.View style={[styles.barWrap, barWrapStyle]}>
        <View style={styles.barTrack}>
          <Animated.View style={[styles.barFill, barFillStyle]} />
        </View>
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#0F6E66',
    zIndex: 100,
    overflow: 'hidden',
  },
  scene: {
    ...StyleSheet.absoluteFillObject,
  },
  art: {
    ...StyleSheet.absoluteFillObject,
    width: '100%',
    height: '100%',
  },
  shimmerSweep: {
    position: 'absolute',
    top: '-10%',
    bottom: '-10%',
    width: SCREEN_W * 0.42,
  },
  barWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: '11%',
    alignItems: 'center',
  },
  barTrack: {
    width: 132,
    height: 2,
    borderRadius: 2,
    backgroundColor: 'rgba(247, 251, 250, 0.22)',
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: 'rgba(247, 251, 250, 0.78)',
  },
})
