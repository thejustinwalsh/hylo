// The first CoreAudio call of a process connects to the audio server, which
// takes about 80 ms, and the first output unit costs about 20 ms more.
// hylo_audio_prepare pays both on a background thread, so that the first
// AudioContext of the app does not. hylo_audio_output says when that is done.
#include <AudioToolbox/AudioToolbox.h>
#include <CoreAudio/CoreAudio.h>
#include <dispatch/dispatch.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>

static atomic_int state; // 0 not asked, 1 connecting, 2 connected

static int read_output(double *rate, uint32_t *channels) {
  AudioObjectPropertyAddress address = {kAudioHardwarePropertyDefaultOutputDevice,
                                        kAudioObjectPropertyScopeGlobal,
                                        kAudioObjectPropertyElementMain};
  AudioDeviceID device = kAudioObjectUnknown;
  UInt32 size = sizeof device;
  if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, NULL, &size, &device) !=
          noErr ||
      device == kAudioObjectUnknown)
    return 0;
  Float64 nominal = 0;
  size = sizeof nominal;
  address.mSelector = kAudioDevicePropertyNominalSampleRate;
  if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, &nominal) != noErr ||
      nominal <= 0)
    return 0;
  address.mSelector = kAudioDevicePropertyStreamConfiguration;
  address.mScope = kAudioObjectPropertyScopeOutput;
  if (AudioObjectGetPropertyDataSize(device, &address, 0, NULL, &size) != noErr || size == 0)
    return 0;
  AudioBufferList *list = malloc(size);
  if (!list) return 0;
  uint32_t count = 0;
  if (AudioObjectGetPropertyData(device, &address, 0, NULL, &size, list) == noErr)
    for (UInt32 i = 0; i < list->mNumberBuffers; i++) count += list->mBuffers[i].mNumberChannels;
  free(list);
  if (count == 0) return 0;
  *rate = nominal;
  *channels = count;
  return 1;
}

static void connect_server(void *unused) {
  (void)unused;
  double rate;
  uint32_t channels;
  read_output(&rate, &channels);
  // Finding the output unit loads the component registry, which is also paid once.
  AudioComponentDescription output = {kAudioUnitType_Output, kAudioUnitSubType_HALOutput,
                                      kAudioUnitManufacturer_Apple, 0, 0};
  AudioComponent component = AudioComponentFindNext(NULL, &output);
  // The first output unit of a process loads its code and reads the device.
  // Make one and discard it. It is never started, so nothing is played.
  AudioUnit unit = NULL;
  if (component && AudioComponentInstanceNew(component, &unit) == noErr && unit) {
    if (AudioUnitInitialize(unit) == noErr) AudioUnitUninitialize(unit);
    AudioComponentInstanceDispose(unit);
  }
  atomic_store(&state, 2);
}

void hylo_audio_prepare(void) {
  int idle = 0;
  if (!atomic_compare_exchange_strong(&state, &idle, 1)) return;
  dispatch_async_f(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), NULL, connect_server);
}

// Returns 1 and fills both values, or 0 when the server is not connected yet
// or there is no usable default output device.
int32_t hylo_audio_output(double *rate, uint32_t *channels) {
  if (atomic_load(&state) != 2) return 0;
  return read_output(rate, channels);
}
