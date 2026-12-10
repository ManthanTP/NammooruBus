import { create } from 'zustand'
import { supabase } from '@/lib/supabase'
import i18n from '@/i18n'
import { normalizeBusReg } from '@/lib/busNumber'
import { getDeviceFingerprint } from '@/lib/keyLockout'

const isTestEnv = typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test'

export const useAuthStore = create((set, get) => ({
  session: null,
  user: null,
  profile: null,
  loading: !isTestEnv,
  initialized: isTestEnv,
  error: null,

  init: async () => {
    try {
      const isTestEnv =
        import.meta.env.MODE === 'test' ||
        (typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname))
      if (isTestEnv && typeof window !== 'undefined' && window.__mockAuth) {
        set({
          session: { user: window.__mockAuth.user },
          user: window.__mockAuth.user,
          profile: window.__mockAuth.profile,
          loading: false,
          initialized: true,
        })
        return
      }

      set({ loading: true, error: null })
      const getSessionPromise = supabase.auth.getSession()
      const timeoutPromise = new Promise((resolve) =>
        setTimeout(() => resolve({ data: { session: null }, timeout: true }), 3500)
      )
      const { data: sessionData, error: sessionError } = await Promise.race([getSessionPromise, timeoutPromise])
      if (sessionError) throw sessionError
      const session = sessionData?.session

      if (session?.user) {
        const { data: profile, error: profileError } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', session.user.id)
          .maybeSingle()

        if (profileError) {
          console.error('Error fetching user profile:', profileError)
        }

        if (profile?.lang && profile.lang !== i18n.language) {
          i18n.changeLanguage(profile.lang)
          localStorage.setItem('nb_lang', profile.lang)
        }

        set({
          session,
          user: session.user,
          profile: profile || { id: session.user.id, role: 'passenger', lang: 'en' },
          loading: false,
          initialized: true,
        })
      } else {
        set({ session: null, user: null, profile: null, loading: false, initialized: true })
      }

      // Listen for auth state changes
      supabase.auth.onAuthStateChange(async (_event, newSession) => {
        if (newSession?.user) {
          const { data: profile } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', newSession.user.id)
            .maybeSingle()

          set({
            session: newSession,
            user: newSession.user,
            profile: profile || { id: newSession.user.id, role: 'passenger', lang: 'en' },
            loading: false,
            initialized: true,
          })
        } else {
          set({ session: null, user: null, profile: null, loading: false, initialized: true })
        }
      })
    } catch (err) {
      console.error('Auth initialization failed:', err)
      set({ session: null, user: null, profile: null, loading: false, initialized: true, error: err.message })
    }
  },

  signIn: async (email, password) => {
    set({ error: null })
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) throw error

      let userProfile = null
      if (data?.user) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', data.user.id)
          .maybeSingle()

        if (profile?.blocked) {
          await supabase.auth.signOut()
          throw new Error('This account has been suspended. Please contact transport support.')
        }

        userProfile = profile || { id: data.user.id, role: 'passenger', lang: 'en' }
        if (userProfile.lang) {
          i18n.changeLanguage(userProfile.lang)
          localStorage.setItem('nb_lang', userProfile.lang)
        }
      }

      set({
        session: data.session,
        user: data.user,
        profile: userProfile,
      })

      return { data, profile: userProfile, error: null }
    } catch (err) {
      set({ error: err.message })
      return { data: null, profile: null, error: err }
    }
  },

  signUp: async (email, password, fullName, preferredLang = 'en', opts = {}) => {
    set({ error: null })
    const { signupIntent = 'passenger', phone = null, skipStoreUpdate = false } = opts || {}
    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: fullName,
            signup_intent: signupIntent,
            ...(phone ? { phone } : {}),
          },
        },
      })
      if (error) throw error

      if (data?.user && !skipStoreUpdate) {
        await supabase
          .from('profiles')
          .update({
            lang: preferredLang,
            ...(phone ? { phone } : {}),
          })
          .eq('id', data.user.id)

        const { data: profile } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', data.user.id)
          .maybeSingle()

        set({
          session: data.session,
          user: data.user,
          profile: profile || { id: data.user.id, role: 'passenger', lang: preferredLang },
        })
      }

      return { data, error: null }
    } catch (err) {
      set({ error: err.message })
      return { data: null, error: err }
    }
  },

  signOut: async () => {
    try {
      await supabase.auth.signOut()
    } catch (err) {
      console.error('Sign out error:', err)
    } finally {
      set({ session: null, user: null, profile: null, loading: false })
    }
  },

  refreshProfile: async () => {
    if (isTestEnv && typeof window !== 'undefined' && window.__mockAuth) {
      return get().profile
    }
    const user = get().user
    if (!user) return null
    const { data: profile } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle()
    if (profile) {
      set({ profile })
    }
    return profile
  },

  updateFullName: async (fullName) => {
    const clean = String(fullName || '').trim()
    if (!clean) return { ok: false, error: 'Name is required' }
    const user = get().user
    const prevProfile = get().profile
    set((state) => ({
      profile: state.profile
        ? { ...state.profile, full_name: clean }
        : user
          ? { id: user.id, role: 'passenger', full_name: clean }
          : null,
      user: state.user
        ? { ...state.user, user_metadata: { ...(state.user.user_metadata || {}), full_name: clean } }
        : null,
    }))
    if (!user?.id || (isTestEnv && typeof window !== 'undefined' && window.__mockAuth)) {
      return { ok: true, full_name: clean }
    }
    try {
      const { error } = await supabase.from('profiles').update({ full_name: clean }).eq('id', user.id)
      if (error) throw error
      supabase.auth.updateUser({ data: { full_name: clean } }).catch(() => {})
      return { ok: true, full_name: clean }
    } catch (err) {
      set({ profile: prevProfile })
      return { ok: false, error: err.message }
    }
  },

  checkBusAvailability: async (busRegNo, excludeDriverId = null) => {
    const clean = normalizeBusReg(busRegNo)
    if (clean.length < 4) return { status: 'invalid', normalized: clean, bus: null, masked_driver: null }
    try {
      const { data, error } = await supabase.rpc('check_bus_availability', {
        p_reg_no: clean,
        p_exclude_driver_id: excludeDriverId || null,
      })
      if (error) throw error
      return data || { status: 'free', normalized: clean, bus: null, masked_driver: null }
    } catch (err) {
      return { status: 'error', normalized: clean, error: err.message }
    }
  },

  verifyAdminSecretKey: async ({ email, secretKey }) => {
    try {
      const { data, error } = await supabase.rpc('verify_admin_secret_key', {
        p_email: String(email || '').trim(),
        p_secret_key: String(secretKey || '').trim(),
        p_device_id: getDeviceFingerprint(),
      })
      if (error) throw error
      return data || { ok: false, code: 'error', error: 'Verification failed.' }
    } catch (err) {
      return { ok: false, code: 'error', error: err.message }
    }
  },

  verifyDriverSignupPrereqs: async ({ email, driverKey, busRegNo, routeId = null, fullName = null, phone = null }) => {
    try {
      const { data, error } = await supabase.rpc('verify_driver_signup_prereqs', {
        p_email: String(email || '').trim(),
        p_driver_key: String(driverKey || '').trim(),
        p_bus_reg_no: normalizeBusReg(busRegNo),
        p_route_id: routeId || null,
        p_full_name: fullName ? fullName.trim() : null,
        p_phone: phone ? phone.trim() : null,
        p_device_id: getDeviceFingerprint(),
      })
      if (error) throw error
      return data || { ok: false, code: 'error', error: 'Verification failed.' }
    } catch (err) {
      return { ok: false, code: 'error', error: err.message }
    }
  },

  completeDriverSignup: async ({ token, phone = null, fullName = null, userId = null, session = null, user = null, preferredLang = 'en' }) => {
    try {
      const { data, error } = await supabase.rpc('complete_driver_signup', {
        p_token: token,
        p_phone: phone ? phone.trim() : null,
        p_full_name: fullName ? fullName.trim() : null,
        p_user_id: userId || null,
      })
      if (error) throw error

      if (session && user) {
        await supabase
          .from('profiles')
          .update({ lang: preferredLang })
          .eq('id', user.id)
        const { data: profile } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', user.id)
          .maybeSingle()
        set({
          session,
          user,
          profile: profile || { id: user.id, role: 'driver', lang: preferredLang, full_name: fullName },
        })
      }

      return { ok: true, data, error: null }
    } catch (err) {
      return { ok: false, data: null, error: err }
    }
  },

  rollbackDriverSignup: async (token, userId = null) => {
    try {
      await supabase.rpc('rollback_unverified_driver_signup', {
        p_token: token,
        p_user_id: userId || null,
      })
      await supabase.auth.signOut().catch(() => {})
      set({ session: null, user: null, profile: null })
    } catch {
      // Best-effort rollback
    }
  },

  setMyBus: async (busRegNo, routeId = null) => {
    try {
      const { data, error } = await supabase.rpc('set_my_bus', {
        p_reg_no: normalizeBusReg(busRegNo),
        p_route_id: routeId || null,
      })
      if (error) throw error
      return { status: data, error: null }
    } catch (err) {
      console.error('setMyBus error:', err)
      return { status: 'error', error: err.message }
    }
  },

  resetPassword: async (email) => {
    const redirectUrl = `${window.location.origin}/reset-password`
    return await supabase.auth.resetPasswordForEmail(email, { redirectTo: redirectUrl })
  },

  updatePassword: async (newPassword) => {
    return await supabase.auth.updateUser({ password: newPassword })
  },

  updateLang: async (lang) => {
    const user = get().user
    set((state) => ({
      profile: state.profile ? { ...state.profile, lang } : null,
    }))
    if (user?.id) {
      try {
        await supabase.from('profiles').update({ lang }).eq('id', user.id)
      } catch (err) {
        console.error('Failed to sync language to profile:', err)
      }
    }
  },
}))
