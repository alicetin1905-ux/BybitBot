import { Bloom, EffectComposer, SMAA, ToneMapping, Vignette } from '@react-three/postprocessing'
import { ToneMappingMode } from 'postprocessing'

/** Light effects of the `postprocessing` engine, joined into one pass: only parts brighter than white text glow. */
export function Effects({ strong }: { strong: boolean }) {
  return (
    <EffectComposer multisampling={0}>
      <Bloom mipmapBlur intensity={strong ? 0.75 : 0.45} luminanceThreshold={0.42} luminanceSmoothing={0.3} radius={0.68} levels={strong ? 7 : 5} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} /><Vignette offset={0.25} darkness={0.55} /><SMAA />
    </EffectComposer>
  )
}
