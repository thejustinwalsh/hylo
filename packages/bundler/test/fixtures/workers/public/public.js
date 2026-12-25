var factor = 2;
onmessage = function (event) {
  postMessage([event.data[0] * factor, event.data[1].size]);
};
