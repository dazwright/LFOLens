#include "PluginProcessor.h"
#include "PluginEditor.h"
#include <algorithm>
#include <cmath>

/** Constructs the unified LFO Lens MIDI FX processor (zero audio buses for AU MIDI FX). */
LFOLensAudioProcessor::LFOLensAudioProcessor()
    : AudioProcessor (BusesProperties()),
      apvts (*this, nullptr, "LFOLensState", createParameterLayout())
{
    lastSentCcValues.fill (-1);
    lastSentCcNumbers.fill (-1);
    lastSentCcChannels.fill (-1);
}

LFOLensAudioProcessor::~LFOLensAudioProcessor() = default;

/** Defines host-automatable global MIDI modulation parameters. */
juce::AudioProcessorValueTreeState::ParameterLayout LFOLensAudioProcessor::createParameterLayout()
{
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> params;

    params.push_back (std::make_unique<juce::AudioParameterFloat> (
        juce::ParameterID { "modDepth", 1 },
        "Mod Depth",
        juce::NormalisableRange<float> (0.0f, 2.0f, 0.01f),
        1.0f));

    return { params.begin(), params.end() };
}

/** Updates an outgoing MIDI CC modulation slot lock-free. */
void LFOLensAudioProcessor::updateMidiCcSlot (int slotIndex,
                                              bool active,
                                              int channel,
                                              int ccNumber,
                                              float value01) noexcept
{
    if (slotIndex < 0 || slotIndex >= kMaxMidiCcSlots)
        return;

    auto& slot = midiCcSlots[static_cast<size_t> (slotIndex)];
    slot.channel.store (juce::jlimit (1, 16, channel), std::memory_order_relaxed);
    slot.ccNumber.store (juce::jlimit (1, 119, ccNumber), std::memory_order_relaxed);
    slot.value01.store (juce::jlimit (0.0f, 1.0f, value01), std::memory_order_relaxed);
    slot.active.store (active, std::memory_order_release);
}

/** Marks all MIDI CC slots at or above activeCount as inactive. */
void LFOLensAudioProcessor::clearUnusedMidiCcSlots (int activeCount) noexcept
{
    const int start = juce::jlimit (0, kMaxMidiCcSlots, activeCount);
    for (int i = start; i < kMaxMidiCcSlots; ++i)
        midiCcSlots[static_cast<size_t> (i)].active.store (false, std::memory_order_release);
}

/** Arms a 1.2-second isolated MIDI CC Learn Pulse on the requested channel & CC number. */
void LFOLensAudioProcessor::triggerMidiCcLearnPulse (int channel, int ccNumber) noexcept
{
    pulseChannel.store (juce::jlimit (1, 16, channel), std::memory_order_relaxed);
    pulseCcNumber.store (juce::jlimit (1, 119, ccNumber), std::memory_order_relaxed);
    pulseRequested.store (true, std::memory_order_release);
}

/** Queues an immediate single MIDI CC message when the user tweaks a target knob manually. */
void LFOLensAudioProcessor::setManualMidiCcValue (int channel, int ccNumber, float value01) noexcept
{
    const int val7 = juce::jlimit (0, 127, static_cast<int> (std::lround (juce::jlimit (0.0f, 1.0f, value01) * 127.0f)));
    manualCcChannel.store (juce::jlimit (1, 16, channel), std::memory_order_relaxed);
    manualCcNumber.store (juce::jlimit (1, 119, ccNumber), std::memory_order_relaxed);
    manualCcValue.store (val7, std::memory_order_relaxed);
    manualCcPending.store (true, std::memory_order_release);
}

/** Returns the most recently observed incoming MIDI CC message from the audio thread. */
LFOLensAudioProcessor::IncomingMidiSnapshot LFOLensAudioProcessor::getLastIncomingMidi() const noexcept
{
    IncomingMidiSnapshot snap;
    snap.seq = incomingMidiSeq.load (std::memory_order_acquire);
    snap.channel = incomingMidiChannel.load (std::memory_order_relaxed);
    snap.cc = incomingMidiCc.load (std::memory_order_relaxed);
    snap.value = incomingMidiValue.load (std::memory_order_relaxed);
    return snap;
}

const juce::String LFOLensAudioProcessor::getName() const { return JucePlugin_Name; }
bool LFOLensAudioProcessor::acceptsMidi() const { return true; }
bool LFOLensAudioProcessor::producesMidi() const { return true; }
bool LFOLensAudioProcessor::isMidiEffect() const { return true; }
double LFOLensAudioProcessor::getTailLengthSeconds() const { return 0.0; }
int LFOLensAudioProcessor::getNumPrograms() { return 1; }
int LFOLensAudioProcessor::getCurrentProgram() { return 0; }
void LFOLensAudioProcessor::setCurrentProgram (int index) { juce::ignoreUnused (index); }
const juce::String LFOLensAudioProcessor::getProgramName (int index) { juce::ignoreUnused (index); return {}; }
void LFOLensAudioProcessor::changeProgramName (int index, const juce::String& newName) { juce::ignoreUnused (index, newName); }

/** Prepares MIDI CC deduplication and Learn pulse timing for playback. */
void LFOLensAudioProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    juce::ignoreUnused (samplesPerBlock);
    currentSampleRate = sampleRate > 0.0 ? sampleRate : 44100.0;

    lastSentCcValues.fill (-1);
    lastSentCcNumbers.fill (-1);
    lastSentCcChannels.fill (-1);
    pulseActive = false;
    pulseSamplesRemaining = 0;
}

void LFOLensAudioProcessor::releaseResources() {}

/** Supports zero-bus AU MIDI FX layout as well as matched mono/stereo VST3 hosts. */
bool LFOLensAudioProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    const auto mainIn = layouts.getMainInputChannelSet();
    const auto mainOut = layouts.getMainOutputChannelSet();

    if (mainIn.isDisabled() && mainOut.isDisabled())
        return true;

    if (mainOut != juce::AudioChannelSet::mono() && mainOut != juce::AudioChannelSet::stereo())
        return false;

    return mainOut == mainIn;
}

/** Tracks host BPM, observes incoming MIDI CC, and emits lock-free outgoing MIDI CC modulation. */
void LFOLensAudioProcessor::processBlock (juce::AudioBuffer<float>& buffer,
                                          juce::MidiBuffer& midiMessages)
{
    juce::ScopedNoDenormals noDenormals;

    if (auto* playHead = getPlayHead())
    {
        if (const auto pos = playHead->getPosition())
        {
            if (const auto bpmOpt = pos->getBpm())
            {
                if (*bpmOpt >= 20.0 && *bpmOpt <= 300.0)
                    hostBpm.store (*bpmOpt, std::memory_order_relaxed);
            }
        }
    }

    for (const auto metadata : midiMessages)
    {
        const auto msg = metadata.getMessage();
        if (msg.isController())
        {
            incomingMidiChannel.store (msg.getChannel(), std::memory_order_relaxed);
            incomingMidiCc.store (msg.getControllerNumber(), std::memory_order_relaxed);
            incomingMidiValue.store (msg.getControllerValue(), std::memory_order_relaxed);
            incomingMidiSeq.fetch_add (1, std::memory_order_release);
        }
    }

    const int numSamples = buffer.getNumSamples();

    if (pulseRequested.exchange (false, std::memory_order_acq_rel))
    {
        pulseTotalSamples = std::max (1, static_cast<int> (currentSampleRate * 1.2));
        pulseSamplesRemaining = pulseTotalSamples;
        pulseLastValue = -1;
        pulseActive = true;
    }

    if (pulseActive)
    {
        const int ch = pulseChannel.load (std::memory_order_relaxed);
        const int cc = pulseCcNumber.load (std::memory_order_relaxed);
        const float progress = 1.0f - (static_cast<float> (pulseSamplesRemaining)
                                       / static_cast<float> (std::max (1, pulseTotalSamples)));
        const float wave = 0.5f - 0.5f * std::cos (progress * juce::MathConstants<float>::twoPi);
        const int val7 = juce::jlimit (0, 127, static_cast<int> (std::lround (wave * 127.0f)));

        if (val7 != pulseLastValue)
        {
            midiMessages.addEvent (juce::MidiMessage::controllerEvent (ch, cc, val7), 0);
            pulseLastValue = val7;
        }

        pulseSamplesRemaining -= std::max (1, numSamples);
        if (pulseSamplesRemaining <= 0)
        {
            pulseActive = false;
            lastSentCcValues.fill (-1);
        }
    }
    else
    {
        if (manualCcPending.exchange (false, std::memory_order_acq_rel))
        {
            const int ch = manualCcChannel.load (std::memory_order_relaxed);
            const int cc = manualCcNumber.load (std::memory_order_relaxed);
            const int val7 = manualCcValue.load (std::memory_order_relaxed);
            midiMessages.addEvent (juce::MidiMessage::controllerEvent (ch, cc, val7), 0);
        }

        for (int i = 0; i < kMaxMidiCcSlots; ++i)
        {
            const auto idx = static_cast<size_t> (i);
            auto& slot = midiCcSlots[idx];
            if (! slot.active.load (std::memory_order_acquire))
            {
                lastSentCcValues[idx] = -1;
                continue;
            }

            const int ch = slot.channel.load (std::memory_order_relaxed);
            const int cc = slot.ccNumber.load (std::memory_order_relaxed);
            const float v = slot.value01.load (std::memory_order_relaxed);
            const int val7 = juce::jlimit (0, 127, static_cast<int> (std::lround (v * 127.0f)));

            if (val7 != lastSentCcValues[idx] || cc != lastSentCcNumbers[idx] || ch != lastSentCcChannels[idx])
            {
                midiMessages.addEvent (juce::MidiMessage::controllerEvent (ch, cc, val7), 0);
                lastSentCcValues[idx] = val7;
                lastSentCcNumbers[idx] = cc;
                lastSentCcChannels[idx] = ch;
            }
        }
    }

    // Clear any extra output channels if hosted in a VST3 audio-passthrough slot
    const int totalNumInputChannels = getTotalNumInputChannels();
    const int totalNumOutputChannels = getTotalNumOutputChannels();
    for (int ch = totalNumInputChannels; ch < totalNumOutputChannels; ++ch)
        buffer.clear (ch, 0, numSamples);
}

bool LFOLensAudioProcessor::hasEditor() const { return true; }
juce::AudioProcessorEditor* LFOLensAudioProcessor::createEditor() { return new LFOLensAudioProcessorEditor (*this); }

void LFOLensAudioProcessor::getStateInformation (juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    if (const auto xml = state.createXml())
        copyXmlToBinary (*xml, destData);
}

void LFOLensAudioProcessor::setStateInformation (const void* data, int sizeInBytes)
{
    if (const auto xmlState = getXmlFromBinary (data, sizeInBytes))
    {
        if (xmlState->hasTagName (apvts.state.getType()))
            apvts.replaceState (juce::ValueTree::fromXml (*xmlState));
    }
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new LFOLensAudioProcessor();
}
