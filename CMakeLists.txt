cmake_minimum_required(VERSION 3.22)

project(LFOLens VERSION 1.0.0)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# On Windows, fetch the Microsoft.Web.WebView2 NuGet package BEFORE initializing JUCE 8
# so JUCE's FindWebView2 resolves JUCE_WEBVIEW2_PACKAGE_LOCATION cleanly on first configure.
if(WIN32)
    set(WEBVIEW2_FETCH_DIR "${CMAKE_CURRENT_BINARY_DIR}/_deps/webview2")
    file(GLOB_RECURSE EXISTING_WEBVIEW2_HEADERS "${WEBVIEW2_FETCH_DIR}/*WebView2.h")

    if(NOT EXISTING_WEBVIEW2_HEADERS)
        file(MAKE_DIRECTORY "${WEBVIEW2_FETCH_DIR}")
        find_program(NUGET_EXECUTABLE NAMES nuget nuget.exe)
        if(NUGET_EXECUTABLE)
            message(STATUS "Fetching Microsoft.Web.WebView2 via NuGet...")
            execute_process(
                COMMAND "${NUGET_EXECUTABLE}" install Microsoft.Web.WebView2
                        -OutputDirectory "${WEBVIEW2_FETCH_DIR}"
                        -NonInteractive
                RESULT_VARIABLE NUGET_RES
            )
            if(NOT NUGET_RES EQUAL 0)
                message(WARNING "NuGet install returned ${NUGET_RES}; falling back to direct NuGet package download.")
            endif()
        endif()

        file(GLOB_RECURSE EXISTING_WEBVIEW2_HEADERS "${WEBVIEW2_FETCH_DIR}/*WebView2.h")
        if(NOT EXISTING_WEBVIEW2_HEADERS)
            set(WEBVIEW2_VER "1.0.2903.40")
            set(WEBVIEW2_NUPKG "${WEBVIEW2_FETCH_DIR}/Microsoft.Web.WebView2.${WEBVIEW2_VER}.zip")
            message(STATUS "Downloading Microsoft.Web.WebView2 ${WEBVIEW2_VER} NuGet package...")
            file(DOWNLOAD
                "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/${WEBVIEW2_VER}"
                "${WEBVIEW2_NUPKG}"
                TLS_VERIFY ON
                STATUS DOWNLOAD_STATUS
            )
            list(GET DOWNLOAD_STATUS 0 DOWNLOAD_CODE)
            if(NOT DOWNLOAD_CODE EQUAL 0)
                message(FATAL_ERROR "Failed to download Microsoft.Web.WebView2 NuGet package: ${DOWNLOAD_STATUS}")
            endif()
            file(ARCHIVE_EXTRACT
                INPUT "${WEBVIEW2_NUPKG}"
                DESTINATION "${WEBVIEW2_FETCH_DIR}/Microsoft.Web.WebView2.${WEBVIEW2_VER}"
            )
        endif()

        file(GLOB_RECURSE EXISTING_WEBVIEW2_HEADERS "${WEBVIEW2_FETCH_DIR}/*WebView2.h")
        if(NOT EXISTING_WEBVIEW2_HEADERS)
            message(FATAL_ERROR "Microsoft.Web.WebView2 package is missing WebView2.h under ${WEBVIEW2_FETCH_DIR}.")
        endif()
    endif()

    set(JUCE_WEBVIEW2_PACKAGE_LOCATION "${WEBVIEW2_FETCH_DIR}" CACHE PATH "WebView2 NuGet package directory" FORCE)
endif()

# Fetch JUCE 8 automatically so CI and local builds require no manual submodules
include(FetchContent)
FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        master
    GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(JUCE)

# Verify the fully offline single-file React/Tailwind Web UI bundle (dist/index.html) exists
set(WEB_DIST_DIR "${CMAKE_CURRENT_SOURCE_DIR}/dist")
set(WEB_DIST_INDEX "${WEB_DIST_DIR}/index.html")
if(NOT EXISTS "${WEB_DIST_INDEX}")
    message(FATAL_ERROR "Offline Web UI bundle not found at ${WEB_DIST_INDEX}. Run 'npm run build' before running CMake.")
endif()

# Embed the fully offline single-file HTML bundle directly into the plugin binary via juce_add_binary_data.
# CMake tracks dist/index.html directly as a build dependency (no configure-time zip step or runtime unzip).
juce_add_binary_data(LFOLensWebAssets
    NAMESPACE LFOLensBinaryData
    HEADER_NAME LFOLensBinaryData.h
    SOURCES
        "${WEB_DIST_INDEX}"
)
set_target_properties(LFOLensWebAssets PROPERTIES POSITION_INDEPENDENT_CODE TRUE)

if(APPLE)
    set(LFO_LENS_FORMATS AU VST3)
else()
    set(LFO_LENS_FORMATS VST3 Standalone)
endif()

# Single unified LFO Lens plugin (AU MIDI FX + VST3) — zero disk scanning, zero external URLs
juce_add_plugin(LFOLens
    COMPANY_NAME "Daz Corp"
    BUNDLE_ID "com.dazcorp.lfolens"
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT TRUE
    IS_MIDI_EFFECT TRUE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    PLUGIN_MANUFACTURER_CODE DazC
    PLUGIN_CODE Lfl1
    FORMATS ${LFO_LENS_FORMATS}
    PRODUCT_NAME "LFO Lens"
    ICON_BIG "${CMAKE_CURRENT_SOURCE_DIR}/installer/assets/daz-corp-icon-512.png"
    NEEDS_WEB_BROWSER TRUE
    NEEDS_WEBVIEW2 TRUE
    VST3_CATEGORIES Fx Modulation
    AU_MAIN_TYPE kAudioUnitType_MIDIProcessor
)

target_sources(LFOLens
    PRIVATE
        native/PluginProcessor.h
        native/PluginProcessor.cpp
        native/PluginEditor.h
        native/PluginEditor.cpp
)

target_compile_definitions(LFOLens
    PUBLIC
        JUCE_WEB_BROWSER=1
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        $<$<PLATFORM_ID:Windows>:JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1>
)

target_link_libraries(LFOLens
    PRIVATE
        LFOLensWebAssets
        juce::juce_audio_utils
        juce::juce_dsp
        juce::juce_gui_extra
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags
)
