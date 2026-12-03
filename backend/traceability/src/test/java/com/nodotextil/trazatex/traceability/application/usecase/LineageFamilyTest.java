package com.nodotextil.trazatex.traceability.application.usecase;

import com.nodotextil.trazatex.sharedkernel.exception.NotFoundException;
import com.nodotextil.trazatex.traceability.domain.model.CompanyPrivacy;
import com.nodotextil.trazatex.traceability.domain.model.ConfigurableField;
import com.nodotextil.trazatex.traceability.domain.model.LineageDirection;
import com.nodotextil.trazatex.traceability.domain.model.Visibility;
import com.nodotextil.trazatex.traceability.domain.model.view.Access;
import com.nodotextil.trazatex.traceability.domain.model.view.VisibleBatch;
import com.nodotextil.trazatex.traceability.domain.model.view.VisibleLineage;
import com.nodotextil.trazatex.traceability.domain.service.LineageAuthorizationPolicy;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

import static com.nodotextil.trazatex.traceability.application.usecase.FakeLineageReadPort.COMPANY_A;
import static com.nodotextil.trazatex.traceability.application.usecase.FakeLineageReadPort.COMPANY_B;
import static com.nodotextil.trazatex.traceability.application.usecase.FakeLineageReadPort.id;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class LineageFamilyTest {

    private static final UUID STRANGER = UUID.fromString("00000000-0000-0000-0000-0000000000c3");

    private final FakeLineageReadPort graph = new FakeLineageReadPort();
    private final LineageQueryService service = new LineageQueryService(graph, new LineageAuthorizationPolicy());

    /** PADRE (A) se divide en NORTE y CENTRO, que pasan a B, y SUR, que se queda en A. */
    private void splitWithTwoTransferredChildren() {
        graph.batch("PADRE", COMPANY_A).batch("NORTE", COMPANY_B).batch("CENTRO", COMPANY_B).batch("SUR", COMPANY_A)
                .split("PADRE", "NORTE", "CENTRO", "SUR")
                .transferred("NORTE", COMPANY_B, "T1").transferred("CENTRO", COMPANY_B, "T1")
                .companyName(COMPANY_A, "Hilandería").companyName(COMPANY_B, "Tejeduría");
    }

    private static Map<UUID, VisibleBatch> batches(VisibleLineage view) {
        return view.nodes().stream().filter(VisibleBatch.class::isInstance).map(VisibleBatch.class::cast)
                .collect(Collectors.toMap(VisibleBatch::id, Function.identity()));
    }

    @Test
    void theReceiverAlsoSeesTheSiblingThatStayedInTheOtherCompany() {
        splitWithTwoTransferredChildren();

        assertThat(batches(service.lineage(id("NORTE"), COMPANY_B))).containsOnlyKeys(id("NORTE"), id("PADRE"));
        VisibleLineage family = service.family(id("NORTE"), COMPANY_B);

        assertThat(batches(family)).containsOnlyKeys(id("NORTE"), id("PADRE"), id("CENTRO"), id("SUR"));
        assertThat(family.direction()).isEqualTo(LineageDirection.BOTH);
        assertThat(family.complete()).isTrue();
        assertThat(family.truncated()).isFalse();
        assertThat(family.edges()).hasSize(3);
        assertThat(batches(family).get(id("PADRE")).level()).isEqualTo(-1);
        assertThat(batches(family).get(id("SUR")).level()).isZero();
    }

    @Test
    void theRequesterSeesTheForeignSiblingButNoneOfItsPrivateFields() {
        splitWithTwoTransferredChildren();

        VisibleBatch sibling = batches(service.family(id("NORTE"), COMPANY_B)).get(id("SUR"));

        assertThat(sibling.access()).isEqualTo(Access.SHARED);
        assertThat(sibling.traceabilityId()).isEqualTo("TT-SUR");
        assertThat(sibling.supplierName()).isNull();
        assertThat(sibling.origin()).isNull();
        assertThat(sibling.quantityKg()).isNull();
        assertThat(sibling.composition()).isNull();
        assertThat(sibling.receptionCharacteristics()).isNull();
        assertThat(sibling.qualityHold()).isNull();
        assertThat(sibling.failureCause()).isNull();
        assertThat(sibling.qualityTests()).isNull();
        assertThat(sibling.name()).isNull();
    }

    @Test
    void theOwnerKeepsEveryFieldOfItsOwnLotsAndNotThoseOfTheOtherCompany() {
        splitWithTwoTransferredChildren();

        Map<UUID, VisibleBatch> seen = batches(service.family(id("SUR"), COMPANY_A));

        assertThat(seen.get(id("PADRE")).access()).isEqualTo(Access.OWN);
        assertThat(seen.get(id("SUR")).quantityKg()).isNotNull();
        assertThat(seen.get(id("NORTE")).access()).isEqualTo(Access.SHARED);
        assertThat(seen.get(id("NORTE")).quantityKg()).isNull();
    }

    @Test
    void onlyTheFieldsTheOwnerSharesBecomeVisible() {
        splitWithTwoTransferredChildren();
        graph.privacy.put(COMPANY_A, CompanyPrivacy.of(Map.of(ConfigurableField.QUANTITY, Visibility.SHARED)));

        VisibleBatch sibling = batches(service.family(id("NORTE"), COMPANY_B)).get(id("SUR"));

        assertThat(sibling.quantityKg()).isNotNull();
        assertThat(sibling.supplierName()).isNull();
    }

    @Test
    void aCompanyThatNeverTouchedTheLotGetsNothingPrivateEither() {
        splitWithTwoTransferredChildren();

        assertThat(batches(service.family(id("NORTE"), STRANGER)).values()).allSatisfy(batch -> {
            assertThat(batch.access()).isEqualTo(Access.SHARED);
            assertThat(batch.quantityKg()).isNull();
            assertThat(batch.supplierName()).isNull();
        });
    }

    @Test
    void itGivesNoNodeThatTheAncestorsDescendantsDidNotAlreadyGive() {
        splitWithTwoTransferredChildren();

        Set<UUID> reachable = new java.util.HashSet<>(batches(service.lineage(id("NORTE"), COMPANY_B)).keySet());
        reachable.addAll(batches(service.descendants(id("PADRE"), COMPANY_B)).keySet());

        assertThat(batches(service.family(id("NORTE"), COMPANY_B)).keySet()).isSubsetOf(reachable);
    }

    @Test
    void branchesThroughTransformationsAreIncludedWithTheirOwnDescendants() {
        graph.batch("FIBRA", "HILO", "OTRO", "TELA", "AJENO")
                .transform("hilar", List.of("FIBRA"), List.of("HILO", "OTRO"))
                .transform("tejer", List.of("OTRO", "AJENO"), List.of("TELA"));

        VisibleLineage family = service.family(id("HILO"), COMPANY_A);

        // AJENO solo es ingrediente de una rama hermana: no es ancestro del consultado ni descendiente de sus ancestros.
        assertThat(batches(family)).containsOnlyKeys(id("HILO"), id("FIBRA"), id("OTRO"), id("TELA"));
        assertThat(batches(family).get(id("TELA")).level()).isEqualTo(1);
    }

    @Test
    void aMissingLotIsNotFoundAndAnIncompleteNeighbourIsReported() {
        graph.batch("A1").provisional("HUECO").split("A1", "HUECO");

        assertThatThrownBy(() -> service.family(id("no-existe"), COMPANY_A)).isInstanceOf(NotFoundException.class);
        assertThat(service.family(id("A1"), COMPANY_A).complete()).isFalse();
    }

    @Test
    void itStopsAtTheSameNumberOfLevelsAsTheOtherQueries() {
        graph.chain("N", 14);

        VisibleLineage family = service.family(id("N0"), COMPANY_A);

        assertThat(batches(family)).hasSize(11);
        assertThat(family.truncated()).isTrue();
    }
}
