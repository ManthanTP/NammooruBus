import { Navigate, Outlet } from 'react-router-dom'
import { useAuthStore } from '@/store/authStore'

export default function DriverRoute({ children }) {
  const { user, profile, initialized } = useAuthStore()

  if (!initialized) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-bg">
        <div className="w-8 h-8 border-4 border-brand border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (!user) {
    return <Navigate to="/driver/signin" replace />
  }

  if (profile?.role !== 'driver' && profile?.role !== 'admin') {
    return <Navigate to="/explore" replace />
  }

  return children ? children : <Outlet />
}
