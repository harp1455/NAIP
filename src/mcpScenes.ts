import { check, integer, requireIdle, type Handler } from './mcpCore'
import { useScenes } from './stores/scenes'

const listScenes: Handler = async (a) => {
  const { offset, limit } = a
  check(integer(offset, 0, Number.MAX_SAFE_INTEGER) && integer(limit, 1, 100))
  const list = useScenes.getState().scenes
  return {
    data: {
      total: list.length,
      items: list.slice(offset, offset + limit).map(({ id, name, reserve, size }) => ({ id, name, reserve, size }))
    }
  }
}

const addScene: Handler = async (a, { ask }) => {
  requireIdle()
  const { name, prompt, negative = '' } = a
  check(
    typeof name === 'string' &&
      name.trim() &&
      name.length <= 100 &&
      typeof prompt === 'string' &&
      prompt.trim() &&
      prompt.length <= 8000 &&
      typeof negative === 'string' &&
      negative.length <= 8000
  )
  await ask('씬 만들기 · 예약 0장\n' + JSON.stringify({ name, prompt, negative }, null, 2))
  requireIdle()
  useScenes.getState().saveScene({ name, prompt, negative, size: null, folderId: null })
  return { data: { created: name, reserve: 0 } }
}

export const sceneHandlers: Record<string, Handler> = {
  list_scenes: listScenes,
  add_scene: addScene
}
