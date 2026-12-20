import { useEffect, useRef } from 'react'
import { useRoomStore } from './store/roomStore'
import { socket } from './hooks/useSocket'
import { useWebRTC } from './hooks/useWebRTC'
import { Routes, Route, useLocation } from 'react-router-dom'
import { Toaster } from 'sonner'
import Home from './pages/Home'
import WaitingRoom from './pages/WaitingRoom'
import Room from './pages/Room'
import Docs from './pages/Docs'
import Dashboard from './pages/Dashboard'
import { MarketingLayout } from './components/layout/MarketingLayout'
import { RoomLayout } from './components/layout/RoomLayout'
import { AnimatePresence } from 'framer-motion'
import { AuthSync } from './components/layout/AuthSync'
import ExperimentalWatch, { ExperimentalLobby } from './pages/ExperimentalWatch'
import { ROOM_V2_ENABLED, V2_ROOM_PATH } from './lib/roomV2/credentials'
import { FriendsSidebar } from './components/room/FriendsSidebar'

function App() {
  const location = useLocation()
  const previousPath = useRef(location.pathname)

  useEffect(() => {
    const priorRoom = previousPath.current.match(/^\/room\/([^/]+)\/(waiting|watch)$/)?.[1]
    const nextRoom = location.pathname.match(/^\/room\/([^/]+)\/(waiting|watch)$/)?.[1]
    previousPath.current = location.pathname
    if (priorRoom && priorRoom !== nextRoom) {
      useWebRTC.getState().disposeRoom()
      const state = useRoomStore.getState()
      if (!state.roomId || state.roomId === decodeURIComponent(priorRoom)) {
        state.clearRoomState()
        socket.disconnect()
      }
    }
  }, [location.pathname])

  return (
    <div className="min-h-screen font-sans selection:bg-teal-500/30 transition-colors duration-300">
      <AuthSync />
      <FriendsSidebar />
      <Toaster theme="dark" position="bottom-right" richColors />
      <AnimatePresence mode="wait">
        <Routes location={location} key={location.pathname}>
          
          {/* Pages WITH the Navigation Header */}
          <Route element={<MarketingLayout />}>
            <Route path="/" element={<Home />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/join/:roomId" element={<Dashboard />} />
            <Route path="/docs" element={<Docs />} />
          </Route>

          {/* Pages WITHOUT the Navigation Header */}
          <Route element={<RoomLayout />}>
            <Route path="/room/:roomId/waiting" element={<WaitingRoom />} />
            <Route path="/room/:roomId/watch" element={<Room />} />
            {ROOM_V2_ENABLED && <>
              <Route path={V2_ROOM_PATH} element={<ExperimentalLobby />} />
              <Route path={V2_ROOM_PATH+'/:roomId'} element={<ExperimentalWatch />} />
            </>}
          </Route>
          
        </Routes>
      </AnimatePresence>
    </div>
  )
}

export default App
