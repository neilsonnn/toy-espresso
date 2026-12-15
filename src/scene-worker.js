import { decodeScene } from './decode.js'

onmessage = async ({ data }) => {
  try {
    const scene = await decodeScene(data)
    postMessage(scene, [scene.nodes.buffer, scene.triangles.buffer])
  } catch (error) {
    postMessage({ error: error.message })
  }
}
