declare const TRAINED_GRAPH:{width:import('./model/graph').Architecture;context:boolean;gain:boolean;separate:boolean};

declare module '*.wgsl' {
  const source: string;
  export default source;
}
declare module '*.hdr' {
  const data: Uint8Array;
  export default data;
}
declare module '*.bin' {
  const data: Uint8Array;
  export default data;
}
declare module '*.png' {
  const data: string;
  export default data;
}
