export const twice = (value: number) => value * 2;

export const progress = () => {
  const event = new ProgressEvent("progress", { lengthComputable: true, loaded: 3, total: 4 });
  const { type, lengthComputable, loaded, total } = event;
  const empty = new ProgressEvent("end");
  return [type, lengthComputable, loaded, total, event instanceof Event, empty.loaded, empty.total];
};
