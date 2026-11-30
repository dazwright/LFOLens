cmake_minimum_required(VERSION 3.22)

project(LFOLens VERSION 1.0.0)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Fetch JUCE 8 automatically so CI and local builds require no manual submodules
include(FetchContent)
FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        master
    GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(JUCE)

# On Windows, ensure the Microsoft.Web.WebView2 NuGet package is available for JUCE 8 WebView2
if(WIN32)
    set(WEBVIEW2_FETCH_DIR "${CMAKE_CURRENT_BINARY_DIR}/_deps/webview2")
    file(GLOB EXISTING_WEBVIEW2_DIRS "${WEBVIEW2_FETCH_DIR}/Microsoft.Web.WebView2*")

    if(NOT EXISTING_WEBVIEW2_DIRS)
        file(MAKE_DIRECTORY "${WEBVIEW2_FETCH_DIR}")
        find_program(NUGET_EXECUTABLE NAMES nuget nuget.exe)
        if(NUGET_EXECUTABLE)
            message(STATUS "Fetching Microsoft.Web.WebView2 via NuGet...")
            execute_process(
                COMMAND "${NUGET_EXECUTABLE}" install Microsoft.Web.WebView2 -OutputDirectory "${WEBVIEW2_FETCH_DIR}" -NonInteractive
                RESULT_VARIABLE NUGET_RES
            )
            if(NOT NUGET_RES EQUAL 0)
                message(WARNING "NuGet install returned ${NUGET_RES}; falling back to direct download.")
            endif()
        endif()

        file(GLOB EXISTING_WEBVIEW2_DIRS "${WEBVIEW2_FETCH_DIR}/Microsoft.Web.WebView2*")
        if(NOT EXISTING_WEBVIEW2_DIRS)
            set(WEBVIEW2_VER "1.0.2903.40")
            set(WEBVIEW2_NUPKG "${WEBVIEW2_FETCH_DIR}/Microsoft.Web.WebView2.${WEBVIEW2_VER}.zip")
            message(STATUS "Downloading Microsoft.Web.WebView2 ${WEBVIEW2_VER} directly...")
            file(DOWNLOAD
                "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/${WEBVIEW2_VER}"
                "${WEBVIEW2_NUPKG}"
                TLS_VERIFY ON
                STATUS DOWNLOAD_STATUS
            )
            list(GET DOWNLOAD_STATUS 0 DOWNLOAD_CODE)
            if(NOT DOWNLOAD_CODE EQUAL 0)
                message(FATAL_ERROR "Failed to download Microsoft.Web.WebView2 package: ${DOWNLOAD_STATUS}")
            endif()
            file(ARCHIVE_EXTRACT
                INPUT "${WEBVIEW2_NUPKG}"
                DESTINATION "${WEBVIEW2_FETCH_DIR}/Microsoft.Web.WebView2.${WEBVIEW2_VER}"
            )
        endif()
    endif()

    set(JUCE_WEBVIEW2_PACKAGE_LOCATION "${WEBVIEW2_FETCH_DIR}" CACHE PATH "WebView2 NuGet package directory" FORCE)
endif()

# Verify that the Vite Web UI bundle (dist/) was built before configuring CMake
set(WEB_DIST_DIR "${CMAKE_CURRENT_SOURCE_DIR}/dist")
if(NOT EXISTS "${WEB_DIST_DIR}/index.html")
    message(FATAL_ERROR "Web UI bundle not found at ${WEB_DIST_DIR}/index.html. Run 'npm run build' before running CMake.")
endif()

# Archive dist/ into a single zip embedded via juce_add_binary_data
set(WEB_DIST_ZIP "${CMAKE_CURRENT_BINARY_DIR}/web_dist.zip")
execute_process(
    COMMAND "${CMAKE_COMMAND}" -E tar cf "${WEB_DIST_ZIP}" --format=zip .
    WORKING_DIRECTORY "${WEB_DIST_DIR}"
    RESULT_VARIABLE ZIP_RESULT
)
if(NOT ZIP_RESULT EQUAL 0)
    message(FATAL_ERROR "Failed to create embedded web asset archive ${WEB_DIST_ZIP} (exit code ${ZIP_RESULT}).")
endif()

juce_add_binary_data(LFOLensWebAssets
    NAMESPACE LFOLensBinaryData
    HEADER_NAME LFOLensBinaryData.h
    SOURCES
        "${WEB_DIST_ZIP}"
)
set_target_properties(LFOLensWebAssets PROPERTIES POSITION_INDEPENDENT_CODE TRUE)

if(APPLE)
    set(LFO_LENS_FORMATS AU VST3)
else()
    set(LFO_LENS_FORMATS VST3 Standalone)
endif()

# Primary Audio FX + MIDI CC Out plugin (AU + VST3)
juce_add_plugin(LFOLens
    COMPANY_NAME "Daz Corp"
    BUNDLE_ID "com.dazcorp.lfolens"
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT TRUE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    PLUGIN_MANUFACTURER_CODE DazC
    PLUGIN_CODE Lfl1
    FORMATS ${LFO_LENS_FORMATS}
    PRODUCT_NAME "LFO Lens"
    NEEDS_WEB_BROWSER TRUE
    NEEDS_WEBVIEW2 TRUE
    VST3_CATEGORIES Fx Modulation
    AU_MAIN_TYPE kAudioUnitType_Effect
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
        LFOLENS_MIDI_FX=0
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

# Companion macOS AU MIDI Effect (aumi) for Logic Pro MIDI FX slots above any Software Instrument
if(APPLE)
    juce_add_plugin(LFOLensMidiFX
        COMPANY_NAME "Daz Corp"
        BUNDLE_ID "com.dazcorp.lfolens.midifx"
        IS_SYNTH FALSE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT TRUE
        IS_MIDI_EFFECT TRUE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE DazC
        PLUGIN_CODE LflM
        FORMATS AU
        PRODUCT_NAME "LFO Lens MIDI"
        NEEDS_WEB_BROWSER TRUE
        AU_MAIN_TYPE kAudioUnitType_MIDIProcessor
    )

    target_sources(LFOLensMidiFX
        PRIVATE
            native/PluginProcessor.h
            native/PluginProcessor.cpp
            native/PluginEditor.h
            native/PluginEditor.cpp
    )

    target_compile_definitions(LFOLensMidiFX
        PUBLIC
            LFOLENS_MIDI_FX=1
            JUCE_WEB_BROWSER=1
            JUCE_USE_CURL=0
            JUCE_VST3_CAN_REPLACE_VST2=0
            JUCE_DISPLAY_SPLASH_SCREEN=0
    )

    target_link_libraries(LFOLensMidiFX
        PRIVATE
            LFOLensWebAssets
            juce::juce_audio_utils
            juce::juce_dsp
            juce::juce_gui_extra
        PUBLIC
            juce::juce_recommended_config_flags
            juce::juce_recommended_warning_flags
    )
endif()
