# The window library: an SDL3 window with a wgpu-native surface.
# build.sh configures this with the SDL3 it built and an unpacked @wgpu-bun package.
cmake_minimum_required(VERSION 3.18)
project(hylo_webgpu_window C)

set(HYLO_WINDOW_SOURCE "" CACHE PATH "The folder with window.c")
set(HYLO_WGPU "" CACHE PATH "An unpacked @wgpu-bun platform package")
find_package(SDL3 REQUIRED CONFIG)

add_library(hylo_webgpu_window SHARED
  "${HYLO_WINDOW_SOURCE}/window.c"
  "${HYLO_WINDOW_SOURCE}/surface.c")
set_target_properties(hylo_webgpu_window PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED ON C_EXTENSIONS OFF)
target_include_directories(hylo_webgpu_window PRIVATE "${HYLO_WGPU}/include")
target_link_libraries(hylo_webgpu_window PRIVATE SDL3::SDL3-shared)

if(MSVC)
  target_compile_options(hylo_webgpu_window PRIVATE /W3 /WX)
  # A DLL exports nothing by default, and the sources carry no export marks.
  set_target_properties(hylo_webgpu_window PROPERTIES WINDOWS_EXPORT_ALL_SYMBOLS ON PREFIX "lib")
  # The npm package has wgpu_native.dll without an import library. Every
  # function that the headers declare goes into one.
  set(names "")
  foreach(header webgpu.h wgpu.h)
    file(STRINGS "${HYLO_WGPU}/include/${header}" lines REGEX "wgpu[A-Z][A-Za-z0-9_]*\\(")
    foreach(line IN LISTS lines)
      if(NOT line MATCHES "^ *(typedef|#)")
        string(REGEX MATCH "wgpu[A-Z][A-Za-z0-9_]*\\(" name "${line}")
        string(REPLACE "(" "" name "${name}")
        list(APPEND names "${name}")
      endif()
    endforeach()
  endforeach()
  list(REMOVE_DUPLICATES names)
  list(JOIN names "\n  " exports)
  file(WRITE "${CMAKE_BINARY_DIR}/wgpu_native.def" "LIBRARY wgpu_native.dll\nEXPORTS\n  ${exports}\n")
  add_custom_command(
    OUTPUT "${CMAKE_BINARY_DIR}/wgpu_native.lib"
    COMMAND "${CMAKE_LINKER}" /lib /nologo /machine:x64
            "/def:${CMAKE_BINARY_DIR}/wgpu_native.def" "/out:${CMAKE_BINARY_DIR}/wgpu_native.lib"
    DEPENDS "${CMAKE_BINARY_DIR}/wgpu_native.def")
  add_custom_target(wgpu_import DEPENDS "${CMAKE_BINARY_DIR}/wgpu_native.lib")
  add_dependencies(hylo_webgpu_window wgpu_import)
  target_link_libraries(hylo_webgpu_window PRIVATE "${CMAKE_BINARY_DIR}/wgpu_native.lib")
else()
  target_compile_options(hylo_webgpu_window PRIVATE -Wall -Wextra -Werror)
  # By name, because libwgpu_native.so has no SONAME and a path would be recorded.
  target_link_directories(hylo_webgpu_window PRIVATE "${HYLO_WGPU}/lib")
  target_link_libraries(hylo_webgpu_window PRIVATE wgpu_native)
  # Every library loads from the folder of the window library.
  set_target_properties(hylo_webgpu_window PROPERTIES
    BUILD_WITH_INSTALL_RPATH ON
    INSTALL_RPATH "$<IF:$<PLATFORM_ID:Darwin>,@loader_path,$ORIGIN>")
endif()

if(APPLE)
  # The Metal shader cache. Other systems compile their shaders as they run.
  enable_language(OBJC)
  target_sources(hylo_webgpu_window PRIVATE "${HYLO_WINDOW_SOURCE}/shaders.m" "${HYLO_WINDOW_SOURCE}/audio-device.c")
  set_source_files_properties("${HYLO_WINDOW_SOURCE}/shaders.m" PROPERTIES COMPILE_OPTIONS "-fno-objc-arc")
  target_link_libraries(hylo_webgpu_window PRIVATE "-framework AppKit" "-framework Metal" "-framework Foundation" "-framework CoreAudio" "-framework AudioToolbox")
endif()
