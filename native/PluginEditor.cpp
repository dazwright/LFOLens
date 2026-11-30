#include "PluginEditor.h"
#include "LFOLensBinaryData.h"
#include <cstring>

namespace
{
juce::String normalizeAssetPath (juce::String rawPath)
{
    rawPath = rawPath.replaceCharacter ('\\', '/');

    const int queryPos = rawPath.indexOfChar ('?');
    if (queryPos >= 0)
        rawPath = rawPath.substring (0, queryPos);

    const int hashPos = rawPath.indexOfChar ('#');
    if (hashPos >= 0)
        rawPath = rawPath.substring (0, hashPos);

    while (rawPath.startsWith ("./"))
        rawPath = rawPath.substring (2);

    while (rawPath.startsWithChar ('/'))
        rawPath = rawPath.substring (1);

    if (rawPath.isEmpty())
        return "index.html";

    return rawPath;
}
} // namespace

juce::var LFOLensAudioProcessorEditor::createHostInfoVar()
{
    auto* obj = new juce::DynamicObject();
    obj->setProperty ("nativeHost", true);
    obj->setProperty ("manufacturer", "Daz Corp");
    obj->setProperty ("pluginName", "LFO Lens");
#if JUCE_MAC
    obj->setProperty ("platform", "macOS");
#elif JUCE_WINDOWS
    obj->setProperty ("platform", "Windows");
#else
    obj->setProperty ("platform", "Linux");
#endif
    return juce::var (obj);
}

juce::WebBrowserComponent::Options LFOLensAudioProcessorEditor::createWebViewOptions (
    LFOLensAudioProcessorEditor& editor)
{
    auto options = juce::WebBrowserComponent::Options {}
                       .withNativeIntegrationEnabled()
                       .withInitialisationData ("lfoLensHost", createHostInfoVar())
                       .withResourceProvider (
                           [&editor] (const juce::String& url)
                           {
                               return editor.getResource (url);
                           })
                       .withEventListener (
                           "lfoLensRequest",
                           [&editor] (const juce::var& message)
                           {
                               editor.handleWebRequest (message);
                           })
                       .withEventListener (
                           "lfoLensModFrame",
                           [&editor] (const juce::var& message)
                           {
                               editor.handleModFrame (message);
                           });

#if JUCE_WINDOWS
    const auto userDataDir = juce::File::getSpecialLocation (juce::File::tempDirectory)
                                 .getChildFile ("DazCorp_LFOLens_WebView2");
    options = options.withBackend (juce::WebBrowserComponent::Options::Backend::webview2)
                  .withWinWebView2Options (
                      juce::WebBrowserComponent::Options::WinWebView2 {}
                          .withUserDataFolder (userDataDir)
                          .withStatusBarDisabled());
#endif

    return options;
}

LFOLensAudioProcessorEditor::LFOLensAudioProcessorEditor (LFOLensAudioProcessor& processorRef)
    : AudioProcessorEditor (&processorRef),
      audioProcessor (processorRef),
      assetCache (loadEmbeddedWebAssets()),
      webView (createWebViewOptions (*this))
{
    addAndMakeVisible (webView);
    webView.goToURL (juce::WebBrowserComponent::getResourceProviderRoot());

    setResizable (true, true);
    setResizeLimits (960, 680, 1920, 1280);
    setSize (1280, 880);

    startTimer (33);
}

LFOLensAudioProcessorEditor::~LFOLensAudioProcessorEditor()
{
    stopTimer();
    activeScanner.reset();
    closeHostedPluginEditorWindow();
}

void LFOLensAudioProcessorEditor::timerCallback()
{
    if (activeScanner != nullptr)
        stepPluginScan();

    if (pageReady)
    {
        auto* payload = new juce::DynamicObject();
        payload->setProperty ("bpm", audioProcessor.getHostBpm());
        payload->setProperty ("vuLeft", static_cast<double> (audioProcessor.getVuLeft()));
        payload->setProperty ("vuRight", static_cast<double> (audioProcessor.getVuRight()));
        payload->setProperty ("peakLeft", audioProcessor.getPeakLeft());
        payload->setProperty ("peakRight", audioProcessor.getPeakRight());
        webView.emitEventIfBrowserIsVisible ("lfoLensTelemetry", juce::var (payload));
    }
}

void LFOLensAudioProcessorEditor::sendResponse (const juce::var& requestId,
                                                bool ok,
                                                const juce::var& data,
                                                const juce::String& error)
{
    auto* resp = new juce::DynamicObject();
    resp->setProperty ("requestId", requestId);
    resp->setProperty ("ok", ok);
    resp->setProperty ("data", data);
    if (error.isNotEmpty())
        resp->setProperty ("error", error);

    webView.emitEventIfBrowserIsVisible ("lfoLensResponse", juce::var (resp));
}

void LFOLensAudioProcessorEditor::handleWebRequest (const juce::var& message)
{
    if (! message.isObject())
        return;

    const auto requestId = message.getProperty ("requestId", {});
    const auto action = message.getProperty ("action", "").toString();
    const auto payload = message.getProperty ("payload", {});

    if (action == "ready" || action == "getPlugins")
    {
        pageReady = true;
        auto* data = new juce::DynamicObject();
        data->setProperty ("hostInfo", createHostInfoVar());
        data->setProperty ("plugins", audioProcessor.serializeKnownPlugins());
        data->setProperty ("activePlugin", audioProcessor.serializeActiveHostedPlugin());
        data->setProperty ("bpm", audioProcessor.getHostBpm());
        data->setProperty ("scanning", activeScanner != nullptr);
        sendResponse (requestId, true, juce::var (data));
        return;
    }

    if (action == "startScan")
    {
        pageReady = true;
        const bool forceRescan = static_cast<bool> (payload.getProperty ("forceRescan", true));
        startPluginScan (forceRescan);
        auto* data = new juce::DynamicObject();
        data->setProperty ("started", true);
        sendResponse (requestId, true, juce::var (data));
        return;
    }

    if (action == "loadPlugin")
    {
        const auto identifier = payload.getProperty ("id", "").toString();
        closeHostedPluginEditorWindow();

        juce::String err;
        if (! audioProcessor.loadHostedPlugin (identifier, err))
        {
            sendResponse (requestId, false, {}, err);
            return;
        }

        auto* data = new juce::DynamicObject();
        data->setProperty ("activePlugin", audioProcessor.serializeActiveHostedPlugin());
        sendResponse (requestId, true, juce::var (data));
        return;
    }

    if (action == "unloadPlugin")
    {
        closeHostedPluginEditorWindow();
        audioProcessor.unloadHostedPlugin();
        auto* data = new juce::DynamicObject();
        data->setProperty ("activePlugin", {});
        sendResponse (requestId, true, juce::var (data));
        return;
    }

    if (action == "setBypass")
    {
        const bool bypassed = static_cast<bool> (payload.getProperty ("bypassed", false));
        audioProcessor.setHostedPluginBypass (bypassed);
        auto* data = new juce::DynamicObject();
        data->setProperty ("bypassed", bypassed);
        sendResponse (requestId, true, juce::var (data));
        return;
    }

    if (action == "openPluginEditor")
    {
        openHostedPluginEditorWindow();
        auto* data = new juce::DynamicObject();
        data->setProperty ("opened", hostedWindow != nullptr);
        sendResponse (requestId, true, juce::var (data));
        return;
    }

    if (action == "setHostedParam")
    {
        const int index = static_cast<int> (payload.getProperty ("index", -1));
        const float value = static_cast<float> (static_cast<double> (payload.getProperty ("value", 0.0)));
        const auto formatted = audioProcessor.setHostedParameterValue (index, value);
        auto* data = new juce::DynamicObject();
        data->setProperty ("text", formatted);
        sendResponse (requestId, true, juce::var (data));
        return;
    }

    if (action == "setDspConfig")
    {
        const bool filterOn = static_cast<bool> (payload.getProperty ("filterEnabled", false));
        const int filterModeIdx = static_cast<int> (payload.getProperty ("filterMode", 0));
        const bool gateOn = static_cast<bool> (payload.getProperty ("gateEnabled", false));
        const bool panOn = static_cast<bool> (payload.getProperty ("panEnabled", false));
        const float wetDry = static_cast<float> (static_cast<double> (payload.getProperty ("wetDryMix", 1.0)));
        const float outGain = static_cast<float> (static_cast<double> (payload.getProperty ("outputGain", 0.78)));

        audioProcessor.setDspConfig (filterOn, filterModeIdx, gateOn, panOn, wetDry, outGain);
        sendResponse (requestId, true, {});
        return;
    }

    sendResponse (requestId, false, {}, "Unknown native action: " + action);
}

void LFOLensAudioProcessorEditor::handleModFrame (const juce::var& message)
{
    if (! message.isObject())
        return;

    audioProcessor.setModulatedInternalParams (
        static_cast<float> (static_cast<double> (message.getProperty ("filterCutoff", 0.56))),
        static_cast<float> (static_cast<double> (message.getProperty ("filterReso", 0.34))),
        static_cast<float> (static_cast<double> (message.getProperty ("filterDrive", 0.14))),
        static_cast<float> (static_cast<double> (message.getProperty ("gateDepth", 0.78))),
        static_cast<float> (static_cast<double> (message.getProperty ("gateFloor", 0.16))),
        static_cast<float> (static_cast<double> (message.getProperty ("panPos", 0.5))),
        static_cast<float> (static_cast<double> (message.getProperty ("panWidth", 0.82))));

    const auto hostedMods = message.getProperty ("hostedParams", {});
    if (hostedMods.isArray())
    {
        if (const auto* arr = hostedMods.getArray())
        {
            for (const auto& entry : *arr)
            {
                if (! entry.isObject())
                    continue;
                const int idx = static_cast<int> (entry.getProperty ("index", -1));
                const float val = static_cast<float> (static_cast<double> (entry.getProperty ("value", 0.0)));
                if (idx >= 0)
                    audioProcessor.setHostedParameterValue (idx, val);
            }
        }
    }
}

void LFOLensAudioProcessorEditor::startPluginScan (bool forceRescan)
{
    activeScanner.reset();
    scanFormatIndex = 0;

    if (forceRescan)
        audioProcessor.getKnownPluginList().clear();

    auto& formatManager = audioProcessor.getFormatManager();
    const int numFormats = formatManager.getNumFormats();

    while (scanFormatIndex < numFormats)
    {
        auto* format = formatManager.getFormat (scanFormatIndex);
        if (format != nullptr)
        {
            const auto searchPaths = format->getDefaultLocationsToSearch();
            activeScanner = std::make_unique<juce::PluginDirectoryScanner> (
                audioProcessor.getKnownPluginList(),
                *format,
                searchPaths,
                true,
                LFOLensAudioProcessor::getDeadMansPedalFile(),
                false);
            break;
        }
        ++scanFormatIndex;
    }

    auto* evt = new juce::DynamicObject();
    evt->setProperty ("scanning", activeScanner != nullptr);
    evt->setProperty ("progress", activeScanner != nullptr ? 2 : 100);
    evt->setProperty ("currentPlugin", activeScanner != nullptr ? "Initializing AU / VST3 scan..." : "");
    evt->setProperty ("plugins", audioProcessor.serializeKnownPlugins());
    webView.emitEventIfBrowserIsVisible ("lfoLensScanProgress", juce::var (evt));
}

void LFOLensAudioProcessorEditor::stepPluginScan()
{
    if (activeScanner == nullptr)
        return;

    juce::String pluginBeingScanned;
    const bool hasMoreInFormat = activeScanner->scanNextFile (true, pluginBeingScanned);
    audioProcessor.removeSelfFromKnownPlugins();

    auto& formatManager = audioProcessor.getFormatManager();
    const int numFormats = std::max (1, formatManager.getNumFormats());

    if (! hasMoreInFormat)
    {
        activeScanner.reset();
        ++scanFormatIndex;

        while (scanFormatIndex < formatManager.getNumFormats())
        {
            if (auto* format = formatManager.getFormat (scanFormatIndex))
            {
                activeScanner = std::make_unique<juce::PluginDirectoryScanner> (
                    audioProcessor.getKnownPluginList(),
                    *format,
                    format->getDefaultLocationsToSearch(),
                    true,
                    LFOLensAudioProcessor::getDeadMansPedalFile(),
                    false);
                break;
            }
            ++scanFormatIndex;
        }
    }

    const bool stillScanning = activeScanner != nullptr;
    int overallProgress = 100;
    if (stillScanning)
    {
        const float formatFraction = activeScanner->getProgress();
        const float combined = (static_cast<float> (scanFormatIndex) + formatFraction)
                               / static_cast<float> (numFormats);
        overallProgress = juce::jlimit (3, 99, static_cast<int> (combined * 100.0f));
    }
    else
    {
        audioProcessor.saveCachedPluginList();
    }

    auto* evt = new juce::DynamicObject();
    evt->setProperty ("scanning", stillScanning);
    evt->setProperty ("progress", overallProgress);
    evt->setProperty ("currentPlugin", pluginBeingScanned);
    evt->setProperty ("plugins", audioProcessor.serializeKnownPlugins());
    webView.emitEventIfBrowserIsVisible ("lfoLensScanProgress", juce::var (evt));
}

void LFOLensAudioProcessorEditor::openHostedPluginEditorWindow()
{
    if (hostedWindow != nullptr)
    {
        hostedWindow->toFront (true);
        return;
    }

    auto* hosted = audioProcessor.getHostedPluginRaw();
    if (hosted == nullptr || ! hosted->hasEditor())
        return;

    if (auto* editor = hosted->createEditorIfNeeded())
    {
        hostedWindow = std::make_unique<HostedPluginWindow> (
            hosted->getName() + " — Hosted by LFO Lens (Daz Corp)",
            editor,
            [this]
            {
                closeHostedPluginEditorWindow();
            });
    }
}

void LFOLensAudioProcessorEditor::closeHostedPluginEditorWindow()
{
    hostedWindow.reset();
}

std::unordered_map<std::string, LFOLensAudioProcessorEditor::EmbeddedAsset>
LFOLensAudioProcessorEditor::loadEmbeddedWebAssets()
{
    std::unordered_map<std::string, EmbeddedAsset> cache;

    juce::MemoryInputStream zipStream (LFOLensBinaryData::web_dist_zip,
                                       static_cast<size_t> (LFOLensBinaryData::web_dist_zipSize),
                                       false);
    juce::ZipFile archive (zipStream);

    const int entryCount = archive.getNumEntries();
    for (int i = 0; i < entryCount; ++i)
    {
        const auto* entry = archive.getEntry (i);
        if (entry == nullptr || entry->filename.endsWithChar ('/'))
            continue;

        if (auto entryStream = std::unique_ptr<juce::InputStream> (archive.createStreamForEntry (i)))
        {
            juce::MemoryBlock block;
            entryStream->readIntoMemoryBlock (block);

            std::vector<std::byte> bytes (block.getSize());
            if (block.getSize() > 0)
                std::memcpy (bytes.data(), block.getData(), block.getSize());

            const auto normalized = normalizeAssetPath (entry->filename);
            const auto ext = normalized.fromLastOccurrenceOf (".", false, false).toLowerCase();

            cache.emplace (normalized.toStdString(),
                           EmbeddedAsset { std::move (bytes), getMimeTypeForExtension (ext) });
        }
    }

    return cache;
}

std::optional<juce::WebBrowserComponent::Resource> LFOLensAudioProcessorEditor::getResource (
    const juce::String& url) const
{
    const auto normalized = normalizeAssetPath (url);
    auto it = assetCache.find (normalized.toStdString());

    if (it == assetCache.end() && ! normalized.containsChar ('.'))
        it = assetCache.find ("index.html");

    if (it == assetCache.end())
        return std::nullopt;

    return juce::WebBrowserComponent::Resource { it->second.bytes, it->second.mimeType };
}

juce::String LFOLensAudioProcessorEditor::getMimeTypeForExtension (const juce::String& extension)
{
    if (extension == "html" || extension == "htm")
        return "text/html";
    if (extension == "js" || extension == "mjs")
        return "text/javascript";
    if (extension == "css")
        return "text/css";
    if (extension == "svg")
        return "image/svg+xml";
    if (extension == "png")
        return "image/png";
    if (extension == "jpg" || extension == "jpeg")
        return "image/jpeg";
    if (extension == "webp")
        return "image/webp";
    if (extension == "woff2")
        return "font/woff2";
    if (extension == "woff")
        return "font/woff";
    if (extension == "json")
        return "application/json";
    if (extension == "ico")
        return "image/x-icon";

    return "application/octet-stream";
}

void LFOLensAudioProcessorEditor::paint (juce::Graphics& g)
{
    g.fillAll (juce::Colour (0xff0a0b0e));
}

void LFOLensAudioProcessorEditor::resized()
{
    webView.setBounds (getLocalBounds());
}
