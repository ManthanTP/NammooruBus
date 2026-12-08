/**
 * Classify authentication, driver-key, and bus-registration errors into
 * user-friendly localized i18n keys and target form fields.
 */

export function classifyAuthError(err, mode = 'signin') {
  const raw =
    (typeof err === 'string' ? err : err?.message || err?.error_description || err?.error || '')
      .toString()
      .trim()
  const lower = raw.toLowerCase()
  const status = err?.status || err?.code

  if (lower.includes('invalid login credentials') || lower.includes('invalid_credentials')) {
    return {
      field: 'password',
      messageKey: 'auth.errors.invalid_credentials',
      defaultMessage: 'Incorrect email or password. Your email has been kept — re-enter your password.',
    }
  }

  if (lower.includes('email not confirmed') || lower.includes('email_not_confirmed')) {
    return {
      field: 'email',
      messageKey: 'auth.errors.email_not_confirmed',
      defaultMessage: 'Please confirm your email address using the link sent to your inbox before signing in.',
    }
  }

  if (
    lower.includes('user already registered') ||
    lower.includes('already been registered') ||
    lower.includes('email_exists')
  ) {
    return {
      field: 'email',
      messageKey: 'auth.errors.email_exists',
      defaultMessage: 'An account with this email already exists. Try signing in instead.',
    }
  }

  if (lower.includes('invalid format') || (lower.includes('unable to validate email') && lower.includes('email'))) {
    return {
      field: 'email',
      messageKey: 'auth.errors.invalid_email',
      defaultMessage: 'Enter a valid email address.',
    }
  }

  if (lower.includes('password should be at least') || lower.includes('weak_password')) {
    return {
      field: 'password',
      messageKey: 'auth.errors.weak_password',
      defaultMessage: 'Password must be at least 6 characters long.',
    }
  }

  if (
    lower.includes('blocked') ||
    lower.includes('suspended') ||
    lower.includes('banned') ||
    lower.includes('account disabled')
  ) {
    return {
      field: 'form',
      messageKey: 'auth.errors.account_blocked',
      defaultMessage: 'This account has been suspended. Please contact Nammooru Bus support.',
    }
  }

  if (
    lower.includes('invalid driver') ||
    lower.includes('invalid_driver_key') ||
    lower.includes('invalid_key') ||
    lower.includes('driver key')
  ) {
    return {
      field: 'driverKey',
      messageKey: 'auth.errors.invalid_driver_key',
      defaultMessage: 'Invalid driver key. Contact your transport administrator for the valid key.',
    }
  }

  if (lower.includes('not_configured')) {
    return {
      field: 'driverKey',
      messageKey: 'auth.errors.driver_key_not_configured',
      defaultMessage: 'Driver registration key is not configured yet. Please contact your admin.',
    }
  }

  if (
    lower.includes('already assigned to another driver') ||
    lower.includes('bus_taken') ||
    lower.includes('already registered') ||
    lower.includes('unique constraint') ||
    lower.includes('idx_buses_reg_no')
  ) {
    return {
      field: 'busRegNo',
      messageKey: 'auth.errors.bus_taken',
      defaultMessage: 'This bus number is already assigned to another driver.',
    }
  }

  if (
    lower.includes('rate limit') ||
    lower.includes('too many') ||
    lower.includes('locked') ||
    status === 429
  ) {
    return {
      field: 'form',
      messageKey: 'auth.errors.rate_limited',
      defaultMessage: 'Too many attempts. Please wait a few minutes and try again.',
    }
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('fetch')
  ) {
    return {
      field: 'form',
      messageKey: 'auth.errors.network_error',
      defaultMessage: 'Network error. Check your internet connection and try again.',
    }
  }

  if (mode === 'signup' || mode === 'driver_signup') {
    return {
      field: 'form',
      messageKey: 'auth.errors.signup_failed',
      defaultMessage: raw || 'Could not create your account. Please check your details and try again.',
    }
  }

  return {
    field: 'form',
    messageKey: 'auth.errors.signin_failed',
    defaultMessage: raw || 'Could not sign in. Please check your details and try again.',
  }
}
