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

juce::WebBrowserComponent::Options LFOLensAudioProcessorEditor::createWebViewOptions (
    LFOLensAudioProcessorEditor& editor)
{
    auto options = juce::WebBrowserComponent::Options {}
                       .withNativeIntegrationEnabled()
                       .withResourceProvider (
                           [&editor] (const juce::String& url)
                           {
                               return editor.getResource (url);
                           });

#if JUCE_WINDOWS
    const auto userDataDir = juce::File::getSpecialLocation (juce::File::tempDirectory)
                                 .getChildFile ("LFOLensAudio_WebView2");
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
    juce::ignoreUnused (audioProcessor);

    addAndMakeVisible (webView);
    webView.goToURL (juce::WebBrowserComponent::getResourceProviderRoot());

    setResizable (true, true);
    setResizeLimits (960, 680, 1920, 1280);
    setSize (1280, 880);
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

    // SPA fallback to index.html for unknown extensionless routes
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
